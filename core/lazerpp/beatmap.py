# Translated from osu! (LegacyBeatmapDecoder, ConvertHitObjectParser, the osu!
# ruleset's hit objects, mods and OsuBeatmapProcessor).
# Copyright (c) ppy Pty Ltd. MIT licence: see NOTICE.md.
"""A beatmap as osu! prepares it for difficulty calculation: decoded, mods applied, stacked."""
import bisect
import math

from .path import BEZIER, CATMULL, LINEAR, PERFECT, SliderPath, _almost

FIRST_LAZER_VERSION = 128
OBJECT_RADIUS = 64.0
PREEMPT_MIN, PREEMPT_MID, PREEMPT_MAX = 450.0, 1200.0, 1800.0
STACK_DISTANCE = 3
TAIL_LENIENCY = -36.0
MAX_COORDINATE = 131072.0


def f32(x):
    """Round to single precision, where osu! keeps a value as a float."""
    import struct

    return struct.unpack("f", struct.pack("f", x))[0]


def difficulty_range(d, lo, mid, hi):
    if d > 5:
        return mid + (hi - mid) * (d - 5) / 5
    if d < 5:
        return mid + (mid - lo) * (d - 5) / 5
    return mid


def inverse_difficulty_range(value, d0, d5, d10):
    sign = lambda v: (v > 0) - (v < 0)
    if sign(value - d5) == sign(d10 - d5):
        return (value - d5) / (d10 - d5) * 5 + 5
    return (value - d5) / (d5 - d0) * 5 + 5


class HitWindows:
    def __init__(self, od):
        self.great = math.floor(difficulty_range(od, 80, 50, 20)) - 0.5
        self.ok = math.floor(difficulty_range(od, 140, 100, 60)) - 0.5
        self.meh = math.floor(difficulty_range(od, 200, 150, 100)) - 0.5


class Obj:
    """A hit object. kind: 'circle', 'slider', 'spinner'; nested slider parts: 'head', 'tick', 'repeat', 'tail'."""

    __slots__ = ("kind", "t", "x", "y", "end", "stack", "scale", "preempt", "fade_in", "path", "repeats", "sv", "ticks_on", "tick_mult",
                 "velocity", "tick_distance", "nested", "span_duration", "progress", "cps", "length", "head", "tail")

    def __init__(self, kind, t, x, y):
        self.kind, self.t, self.x, self.y = kind, t, x, y
        self.end = t
        self.stack = 0
        self.scale = 1.0
        self.preempt = 600.0
        self.fade_in = 400.0
        self.nested = []

    @property
    def radius(self):
        return OBJECT_RADIUS * self.scale

    @property
    def stack_offset(self):
        return self.stack * self.scale * -6.4

    @property
    def pos(self):
        return (self.x, self.y)

    @property
    def stacked(self):
        o = self.stack_offset
        return (self.x + o, self.y + o)

    @property
    def end_pos(self):
        if self.kind != "slider":
            return (self.x, self.y)
        p = self.path.position_at(self.span_count % 2)
        return (self.x + p[0], self.y + p[1])

    @property
    def stacked_end(self):
        e, o = self.end_pos, self.stack_offset
        return (e[0] + o, e[1] + o)

    @property
    def span_count(self):
        return self.repeats + 1

    @property
    def duration(self):
        return self.end - self.t


def _parse_float(s, limit=MAX_COORDINATE):
    v = float(s)
    if math.isnan(v) or abs(v) > limit:
        raise ValueError("value out of range")
    return v


def _path_type(token):
    c = token[0]
    if c == "B":
        if len(token) > 1 and token[1:].isdigit() and int(token[1:]) > 0:
            return (BEZIER, int(token[1:]))
        return (BEZIER, None)
    if c == "L":
        return (LINEAR, None)
    if c == "P":
        return (PERFECT, None)
    return (CATMULL, None)


def _is_linear(p0, p1, p2):
    return _almost(0, (p1[1] - p0[1]) * (p2[0] - p0[0]) - (p1[0] - p0[0]) * (p2[1] - p0[1]))


def _convert_points(kind, points, end_point, version):
    vertices = [[p[0], p[1], None] for p in points]
    if kind[0] == PERFECT:
        extra = 0 if end_point is None else 1
        if version < FIRST_LAZER_VERSION:
            if len(vertices) + extra != 3:
                kind = (BEZIER, None)
            elif _is_linear(points[0], points[1], end_point if end_point is not None else points[2]):
                kind = (LINEAR, None)
        elif len(vertices) + extra > 3:
            kind = (BEZIER, None)
    vertices[0][2] = kind
    out = []
    start = 0
    end = 0
    n = len(vertices)
    while True:
        end += 1
        if end >= n:
            break
        if vertices[end][:2] != vertices[end - 1][:2]:
            continue
        if kind[0] == CATMULL and end > 1 and version < FIRST_LAZER_VERSION:
            continue
        if end == n - 1:
            continue
        vertices[end - 1][2] = kind
        out.extend(vertices[start:end])
        start = end + 1
    if start < end:
        out.extend(vertices[start:end])
    return out


def _convert_path(text, pos, version):
    points = []
    segments = []
    for s in text.split("|"):
        if s[0].isalpha():
            segments.append((_path_type(s), len(points)))
            if not points:
                points.append((0.0, 0.0))
        else:
            a, b = s.split(":")[:2]
            x, y = _parse_float(a), _parse_float(b)
            if version < FIRST_LAZER_VERSION:
                x, y = float(int(x)), float(int(y))
            points.append((x - pos[0], y - pos[1]))
    out = []
    for i, (kind, start) in enumerate(segments):
        if i < len(segments) - 1:
            end = segments[i + 1][1]
            out.extend(_convert_points(kind, points[start:end], points[end], version))
        else:
            out.extend(_convert_points(kind, points[start:], None, version))
    return [tuple(v) for v in out]


class Beatmap:
    """A decoded .osu file, before mods."""

    def __init__(self, text):
        self.version = 14
        self.mode = 0
        self.stack_leniency = 0.7
        self.hp = self.cs = self.od = self.ar = 5.0
        self.slider_multiplier = 1.4
        self.tick_rate = 1.0
        self.timing = []      # (time, beat length), sorted
        self.difficulty = []  # (time, slider velocity, generate ticks), sorted
        self.raw_objects = []
        self._decode(text)

    # -- control points ---------------------------------------------------------

    def timing_at(self, t):
        if not self.timing:
            return 1000.0
        i = bisect.bisect_right(self._timing_times, t) - 1
        return self.timing[max(i, 0)][1]

    def difficulty_at(self, t):
        i = bisect.bisect_right(self._difficulty_times, t) - 1
        if i < 0:
            return (1.0, True)
        return self.difficulty[i][1:]

    def _decode(self, text):
        section = None
        has_ar = False
        first = True
        timing = {}
        difficulty = {}
        pending = []
        pending_time = [None]

        def difficulty_now(t):
            times = sorted(difficulty)
            i = bisect.bisect_right(times, t) - 1
            return difficulty[times[i]] if i >= 0 else (1.0, True)

        def flush():
            seen = set()
            for kind, value in reversed(pending):
                if kind in seen:
                    continue
                seen.add(kind)
                if kind == "timing":
                    timing[pending_time[0]] = value
                elif difficulty_now(pending_time[0]) != value:  # a point that changes nothing is not stored
                    difficulty[pending_time[0]] = value
            pending.clear()

        lines = text.splitlines()
        offset = 0
        for raw in lines:
            line = raw.strip() if section != "HitObjects" else raw.strip()
            if first:
                if "osu file format v" in line:
                    try:
                        self.version = int(line.split("v")[-1].strip())
                    except ValueError:
                        pass
                    offset = 24 if self.version < 5 else 0
                    first = False
                    continue
            if not line or line.startswith("//"):
                continue
            if line.startswith("[") and line.endswith("]"):
                section = line[1:-1]
                continue
            try:
                if section == "General" and ":" in line:
                    k, v = [p.strip() for p in line.split(":", 1)]
                    if k == "StackLeniency":
                        self.stack_leniency = f32(float(v))
                    elif k == "Mode":
                        self.mode = int(v)
                elif section == "Difficulty" and ":" in line:
                    k, v = [p.strip() for p in line.split(":", 1)]
                    if k == "HPDrainRate":
                        self.hp = f32(float(v))
                    elif k == "CircleSize":
                        self.cs = f32(float(v))
                    elif k == "OverallDifficulty":
                        self.od = f32(float(v))
                        if not has_ar:
                            self.ar = self.od
                    elif k == "ApproachRate":
                        self.ar = f32(float(v))
                        has_ar = True
                    elif k == "SliderMultiplier":
                        self.slider_multiplier = float(v)
                    elif k == "SliderTickRate":
                        self.tick_rate = float(v)
                elif section == "TimingPoints":
                    p = line.split(",")
                    if len(p) < 2:
                        continue
                    time = float(p[0].strip()) + offset
                    beat = float(p[1].strip())
                    speed = 100.0 / -beat if beat < 0 else 1.0
                    change = True
                    if len(p) >= 7:
                        change = p[6].strip()[:1] == "1"
                    if time != pending_time[0]:
                        flush()
                    if change:
                        if math.isnan(beat):
                            raise ValueError("beat length NaN")
                        pending.insert(0, ("timing", min(60000.0, max(6.0, beat))))
                    point = ("difficulty", (min(10.0, max(0.1, speed)), not math.isnan(beat)))
                    if change:
                        pending.insert(0, point)
                    else:
                        pending.append(point)
                    pending_time[0] = time
                elif section == "HitObjects":
                    self._hit_object(line, offset)
            except (ValueError, IndexError):
                continue
        flush()
        self.hp = min(10.0, max(0.0, self.hp))
        self.cs = min(10.0, max(0.0, self.cs))
        self.od = min(10.0, max(0.0, self.od))
        self.ar = min(10.0, max(0.0, self.ar))
        self.slider_multiplier = min(3.6, max(0.4, self.slider_multiplier))
        self.tick_rate = min(8.0, max(0.5, self.tick_rate))
        self.timing = sorted(timing.items())
        self._timing_times = [t for t, _ in self.timing]
        self.difficulty = sorted((t, v[0], v[1]) for t, v in difficulty.items())
        self._difficulty_times = [d[0] for d in self.difficulty]
        self.raw_objects.sort(key=lambda o: o["t"])  # stable, as osu!'s OrderBy

    def _hit_object(self, line, offset):
        p = line.split(",")
        x = min(512.0, max(0.0, _parse_float(p[0])))
        y = min(512.0, max(0.0, _parse_float(p[1])))
        if self.version < FIRST_LAZER_VERSION:
            x, y = float(int(x)), float(int(y))
        t = float(p[2]) + offset
        kind = int(p[3]) & ~0x70 & ~4
        if kind & 1:
            self.raw_objects.append(dict(kind="circle", t=t, x=x, y=y))
        elif kind & 2:
            repeats = int(p[6])
            if repeats > 9000:
                raise ValueError("repeat count too high")
            repeats = max(0, repeats - 1)
            length = None
            if len(p) > 7:
                length = max(0.0, _parse_float(p[7]))
                if length == 0:
                    length = None
            self.raw_objects.append(dict(kind="slider", t=t, x=x, y=y, repeats=repeats, length=length, cps=_convert_path(p[5], (x, y), self.version)))
        elif kind & 8:
            self.raw_objects.append(dict(kind="spinner", t=t, x=256.0, y=192.0, end=t + max(0.0, float(p[5]) + offset - t)))
        # anything else (a mania hold) is not an osu! object


class Playable:
    """The beatmap as played with a set of mods: what the difficulty calculator reads.

    mods: {acronym: {setting: value}}, e.g. {"HD": {}, "DT": {"speed_change": 1.4}}.
    """

    def __init__(self, beatmap, mods):
        self.beatmap = beatmap
        self.mods = mods
        hp, cs, od, ar = beatmap.hp, beatmap.cs, beatmap.od, beatmap.ar
        if "DA" in mods:
            s = mods["DA"]
            if s.get("drain_rate") is not None: hp = f32(float(s["drain_rate"]))
            if s.get("overall_difficulty") is not None: od = f32(float(s["overall_difficulty"]))
            if s.get("circle_size") is not None: cs = f32(float(s["circle_size"]))
            if s.get("approach_rate") is not None: ar = f32(float(s["approach_rate"]))
        if "EZ" in mods:
            cs, ar, hp, od = f32(cs * 0.5), f32(ar * 0.5), f32(hp * 0.5), f32(od * 0.5)
        if "HR" in mods:
            hp = min(f32(hp * f32(1.4)), 10.0)
            od = min(f32(od * f32(1.4)), 10.0)
            cs = min(f32(cs * f32(1.3)), 10.0)
            ar = min(f32(ar * f32(1.4)), 10.0)
        self.hp, self.cs, self.od, self.ar = hp, cs, od, ar
        rate = 1.0
        for acronym, default in (("DT", 1.5), ("NC", 1.5), ("HT", 0.75), ("DC", 0.75)):
            if acronym in mods:
                rate = float(mods[acronym].get("speed_change", default) or default)
        self.rate = rate
        self.windows = HitWindows(od)
        self.objects = [self._build(o) for o in beatmap.raw_objects]
        if "HR" in mods:
            for o in self.objects:
                self._flip(o)
        self._stack()
        for o in self.objects:
            for n in o.nested:
                n.stack = o.stack

    # -- objects ----------------------------------------------------------------

    def _defaults(self, o):
        o.preempt = float(int(difficulty_range(self.ar, PREEMPT_MAX, PREEMPT_MID, PREEMPT_MIN)))
        o.fade_in = 400 * min(1, o.preempt / PREEMPT_MIN)
        o.scale = f32(f32((1.0 - 0.7 * (self.cs - 5) / 5)) / 2 * f32(1.00041))

    def _build(self, raw):
        bm = self.beatmap
        o = Obj(raw["kind"], raw["t"], raw["x"], raw["y"])
        self._defaults(o)
        if raw["kind"] == "spinner":
            o.end = raw["end"]
        elif raw["kind"] == "slider":
            o.repeats = raw["repeats"]
            o.cps = raw["cps"]
            o.length = raw["length"]
            o.path = SliderPath(list(o.cps), o.length)
            sv, ticks_on = bm.difficulty_at(o.t)
            o.sv, o.ticks_on = sv, ticks_on
            o.tick_mult = (1.0 / sv) if bm.version < 8 else 1.0
            beat = bm.timing_at(o.t)
            as_beat_length = -100 / sv
            bpm_mult = min(1000.0, max(10.0, f32(-as_beat_length))) / 100.0 if as_beat_length < 0 else 1.0
            o.velocity = 100.0 * bm.slider_multiplier / (beat * bpm_mult)
            scoring = o.velocity * beat
            o.tick_distance = scoring / bm.tick_rate * o.tick_mult if ticks_on else math.inf
            o.end = o.t + o.span_count * o.path.distance / o.velocity
            o.span_duration = o.duration / o.span_count
            self._nested(o)
        return o

    def _nested(self, o):
        """SliderEventGenerator, as Slider.CreateNestedHitObjects uses it (the legacy last tick is left out)."""
        path = o.path
        spans = o.span_count
        span_duration = o.span_duration
        length = min(100000.0, path.distance)
        tick_distance = min(length, max(0.0, o.tick_distance))
        min_from_end = o.velocity * 10
        nested = []

        def part(kind, t, progress):
            n = Obj(kind, t, 0.0, 0.0)
            n.progress = progress
            n.scale, n.preempt, n.fade_in = o.scale, o.preempt, o.fade_in
            nested.append(n)
            return n

        o.head = part("head", o.t, 0.0)
        for span in range(spans):
            span_start = o.t + span * span_duration
            reverse = span % 2 == 1
            if tick_distance != 0:
                ticks = []
                d = tick_distance
                while d <= length:
                    if d >= length - min_from_end:
                        break
                    progress = d / length
                    time_progress = 1 - progress if reverse else progress
                    ticks.append((span_start + time_progress * span_duration, progress))
                    d += tick_distance
                if reverse:
                    ticks.reverse()
                for t, progress in ticks:
                    part("tick", t, progress)
            if span < spans - 1:
                part("repeat", o.t + (span + 1) * span_duration, (span + 1) % 2)
        o.tail = part("tail", o.t + spans * span_duration, spans % 2)
        nested.sort(key=lambda n: n.t)  # stable
        o.nested = nested
        self._place_nested(o)

    def _place_nested(self, o):
        for n in o.nested:
            if n.kind == "head":
                n.x, n.y = o.x, o.y
            elif n.kind == "tail":
                n.x, n.y = o.end_pos
            else:
                p = o.path.position_at(n.progress)
                n.x, n.y = o.x + p[0], o.y + p[1]

    def _flip(self, o):
        """Hard Rock: mirror top to bottom."""
        o.y = 384 - o.y
        if o.kind == "slider":
            o.cps = [(x, -y, kind) for x, y, kind in o.cps]
            o.path = SliderPath(list(o.cps), o.length)
            self._place_nested(o)

    # -- stacking (OsuBeatmapProcessor) -------------------------------------------

    def _stack(self):
        objs = self.objects
        if not objs:
            return
        for o in objs:
            o.stack = 0
        dist = lambda a, b: math.hypot(a[0] - b[0], a[1] - b[1])
        leniency = self.beatmap.stack_leniency
        threshold = lambda o: f32(int(o.preempt) * leniency)
        if self.beatmap.version >= 6:
            n_objs = len(objs)
            i = n_objs - 1
            while i > 0:
                n = i
                obj_i = objs[i]
                if obj_i.stack != 0 or obj_i.kind == "spinner":
                    i -= 1
                    continue
                thr = threshold(obj_i)
                if obj_i.kind == "circle":
                    while True:
                        n -= 1
                        if n < 0:
                            break
                        obj_n = objs[n]
                        if obj_n.kind == "spinner":
                            continue
                        if int(obj_i.t) - int(obj_n.end) > thr:
                            break
                        if obj_n.kind == "slider" and dist(obj_n.end_pos, obj_i.pos) < STACK_DISTANCE:
                            offset = obj_i.stack - obj_n.stack + 1
                            for j in range(n + 1, i + 1):
                                obj_j = objs[j]
                                if dist(obj_n.end_pos, obj_j.pos) < STACK_DISTANCE:
                                    obj_j.stack -= offset
                            break
                        if dist(obj_n.pos, obj_i.pos) < STACK_DISTANCE:
                            obj_n.stack = obj_i.stack + 1
                            obj_i = obj_n
                elif obj_i.kind == "slider":
                    while True:
                        n -= 1
                        if n < 0:
                            break
                        obj_n = objs[n]
                        if obj_n.kind == "spinner":
                            continue
                        if obj_i.t - obj_n.t > thr:
                            break
                        if dist(obj_n.end_pos, obj_i.pos) < STACK_DISTANCE:
                            obj_n.stack = obj_i.stack + 1
                            obj_i = obj_n
                i -= 1
        else:
            for i in range(len(objs)):
                curr = objs[i]
                if curr.stack != 0 and curr.kind != "slider":
                    continue
                start_time = curr.end
                slider_stack = 0
                for j in range(i + 1, len(objs)):
                    thr = threshold(objs[i])
                    if objs[j].t - thr > start_time:
                        break
                    if curr.kind == "slider":
                        p = curr.path.position_at(1)
                        position2 = (curr.x + p[0], curr.y + p[1])
                    else:
                        position2 = curr.pos
                    if dist(objs[j].pos, curr.pos) < STACK_DISTANCE:
                        curr.stack += 1
                        start_time = objs[j].t
                    elif dist(objs[j].pos, position2) < STACK_DISTANCE:
                        slider_stack += 1
                        objs[j].stack -= slider_stack
                        start_time = objs[j].t

    # -- counts ------------------------------------------------------------------

    def max_combo(self):
        combo = 0
        for o in self.objects:
            if o.kind == "slider":
                combo += len(o.nested)  # head, ticks, repeats and tail each add one
            else:
                combo += 1
        return combo
