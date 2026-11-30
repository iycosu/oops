# Translated from osu! (osu.Game.Rulesets.Osu/Difficulty and
# osu.Game/Rulesets/Difficulty), release 2026.1117.0-lazer.
# Copyright (c) ppy Pty Ltd. MIT licence: see NOTICE.md.
"""osu!'s difficulty calculation for osu!standard: the attributes the pp formula needs."""
import bisect
import math

NORMALISED_RADIUS = 50
NORMALISED_DIAMETER = 100
MIN_DELTA_TIME = 25
MAXIMUM_SLIDER_RADIUS = NORMALISED_RADIUS * 2.4
ASSUMED_SLIDER_RADIUS = NORMALISED_RADIUS * 1.8
TAIL_LENIENCY = -36.0
PERFORMANCE_BASE_MULTIPLIER = 1.12
PERFORMANCE_NORM_EXPONENT = 1.1
DIFFICULTY_VERSION = 20260706
RAD = math.radians

# ---- DiffUtils -------------------------------------------------------------------


def clamp(x, lo, hi):
    return lo if x < lo else hi if x > hi else x


def bpm_to_ms(bpm, delimiter=4):
    return 60000.0 / delimiter / bpm


def ms_to_bpm(ms, delimiter=4):
    return 60000.0 / (ms * delimiter)


def logistic(x, midpoint, multiplier, max_value=1.0):
    return max_value / (1 + _exp(multiplier * (midpoint - x)))


def logistic_exp(exponent, max_value=1.0):
    return max_value / (1 + _exp(exponent))


def _exp(x):
    try:
        return math.exp(x)
    except OverflowError:
        return math.inf


def power(x, p):
    try:
        return math.pow(x, p)
    except (OverflowError, ValueError):
        if x < 0:
            return math.nan
        return math.inf


def norm(p, *values):
    return power(sum(power(v, p) for v in values), 1.0 / p)


def smoothstep(x, start, end):
    x = clamp((x - start) / (end - start), 0.0, 1.0)
    return x * x * (3.0 - 2.0 * x)


def smootherstep(x, start, end):
    x = clamp((x - start) / (end - start), 0.0, 1.0)
    return x * x * x * (x * (6.0 * x - 15.0) + 10.0)


def smoothstep_bell(x):
    x = 0.5 - abs(x - 0.5)
    x = clamp(x * 2.0, 0.0, 1.0)
    return x * x * (3.0 - 2.0 * x)


def reverse_lerp(x, start, end):
    return clamp((x - start) / (end - start), 0.0, 1.0)


def lerp(a, b, t):
    return a + (b - a) * t


def erf(x):
    if x == 0:
        return 0.0
    if x == math.inf:
        return 1.0
    if x == -math.inf:
        return -1.0
    if math.isnan(x):
        return math.nan
    t = 1.0 / (1.0 + 0.3275911 * abs(x))
    tau = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))))
    e = 1.0 - tau * math.exp(-x * x)
    return e if x >= 0 else -e


def erf_inv(x):
    if x <= -1:
        return -math.inf
    if x >= 1:
        return math.inf
    if x == 0:
        return 0.0
    a = 0.147
    sgn = 1 if x > 0 else -1
    x = abs(x)
    ln = math.log(1 - x * x)
    t1 = 2 / (math.pi * a) + ln / 2
    t2 = ln / a
    base = math.sqrt(t1 * t1 - t2) - t1
    c = power((x - 0.85) / 0.293, 8) if x >= 0.85 else 0
    return sgn * (math.sqrt(base) + c)


def _div(a, b):
    """Division as C# doubles do it: a / 0 is infinity (or NaN for 0 / 0), not an error."""
    if b == 0:
        if a == 0 or math.isnan(a):
            return math.nan
        return math.inf if a > 0 else -math.inf
    return a / b


def _dist(a, b):
    return math.hypot(a[0] - b[0], a[1] - b[1])


# ---- the difficulty hit object ------------------------------------------------------


class DHO:
    """One object as the difficulty calculation sees it (OsuDifficultyHitObject)."""

    def __init__(self, obj, last, rate, objects, index, great_window):
        self.base = obj
        self.last = last
        self.objects = objects
        self.index = index
        self.rate = rate
        self.delta = (obj.t - last.t) / rate
        self.start = obj.t / rate
        self.end = obj.end / rate
        # spinners have no hit window
        self.window_great = 0.0 if obj.kind == "spinner" else 2 * great_window / rate
        self.adjusted_delta = max(self.delta, MIN_DELTA_TIME)
        prev = self.previous(0)
        self.last_end_delta = max(self.start - prev.end, MIN_DELTA_TIME) if prev is not None else self.adjusted_delta
        self.jump = self.lazy_jump = self.min_jump = 0.0
        self.min_jump_time = 0.0
        self.travel = 0.0
        self.travel_time = 0.0
        self.lazy_end = None
        self.lazy_travel = 0.0
        self.lazy_travel_time = 0.0
        self.angle = None
        self.vector_angle = None
        self._slider_cursor()
        self._distances()

    def previous(self, skip=0):
        i = self.index - (skip + 1)
        return self.objects[i] if 0 <= i < len(self.objects) else None

    def next(self, skip=0):
        i = self.index + (skip + 1)
        return self.objects[i] if 0 <= i < len(self.objects) else None

    @property
    def preempt(self):
        return self.base.preempt / self.rate

    @property
    def small_circle_bonus(self):
        return max(1.0, 1.0 + (30 - self.base.radius) / 70)

    @property
    def od(self):
        return (79.5 - self.window_great / 2) / 6

    def opacity_at(self, time, hidden):
        b = self.base
        if time > b.t:
            return 0.0
        fade_in_start = b.t - b.preempt
        fade_in = 400 * min(1, b.preempt / 450.0)
        if hidden:
            fade_out_start = b.t - b.preempt + b.fade_in
            fade_out = b.preempt * 0.3
            return min(clamp((time - fade_in_start) / fade_in, 0.0, 1.0), 1.0 - clamp((time - fade_out_start) / fade_out, 0.0, 1.0))
        return clamp((time - fade_in_start) / fade_in, 0.0, 1.0)

    def doubletap_feasibility(self, nxt):
        if nxt is None:
            return 0.0
        curr = max(1, self.delta)
        nxt_delta = max(1, nxt.delta)
        diff = abs(nxt_delta - curr)
        speed_ratio = curr / max(curr, diff)
        window_ratio = power(min(1, _div(curr, self.window_great)), 5)
        distance_factor = power(reverse_lerp(self.lazy_jump, NORMALISED_DIAMETER, NORMALISED_RADIUS), 2)
        return 1.0 - power(speed_ratio, distance_factor * (1 - window_ratio))

    def _end_cursor(self):
        return self.lazy_end if self.lazy_end is not None else self.base.stacked

    def _distances(self):
        b, last = self.base, self.last
        rate = self.rate
        if b.kind == "slider":
            self.travel = self.lazy_travel * max(1, power(b.repeats, 0.3))
            self.travel_time = max(self.lazy_travel_time / rate, MIN_DELTA_TIME)
        self.min_jump_time = self.adjusted_delta
        if b.kind == "spinner" or last.kind == "spinner":
            return
        scaling = NORMALISED_RADIUS / b.radius
        last_d = self.previous(0)
        last_last_d = self.previous(1)
        last_cursor = last_d._end_cursor() if last_d is not None else last.stacked
        pos = b.stacked
        self.jump = _dist(last.stacked, pos) * scaling
        self.lazy_jump = _dist(pos, last_cursor) * scaling
        self.min_jump = self.lazy_jump
        if last.kind == "slider" and last_d is not None:
            last_travel_time = max(last_d.lazy_travel_time / rate, MIN_DELTA_TIME)
            self.min_jump_time = max(self.adjusted_delta - last_travel_time, MIN_DELTA_TIME)
            tail_jump = _dist(last.tail.stacked, pos) * scaling
            self.min_jump = max(0, min(self.lazy_jump - (MAXIMUM_SLIDER_RADIUS - ASSUMED_SLIDER_RADIUS), tail_jump - MAXIMUM_SLIDER_RADIUS))
        if last_last_d is not None and last_last_d.base.kind != "spinner":
            if last_d.base.kind == "slider" and last_d.travel > 0:
                last_cursor = last_d.base.head.stacked
            last_last_cursor = last_last_d._end_cursor()
            angle = _angle(pos, last_cursor, last_last_cursor)
            slider_angle = self._slider_angle(last_d, last_last_cursor)
            v = (pos[0] - last_cursor[0], pos[1] - last_cursor[1])
            self.vector_angle = math.atan2(abs(v[1]), abs(v[0]))
            self.angle = min(angle, slider_angle)

    def _slider_angle(self, last_d, last_last_cursor):
        last_cursor = last_d._end_cursor()
        if last_d.base.kind == "slider" and last_d.travel > 0:
            last_last_cursor = last_d.base.nested[-2].stacked
        return _angle(self.base.stacked, last_cursor, last_last_cursor)

    def _slider_cursor(self):
        s = self.base
        if s.kind != "slider" or self.lazy_end is not None:
            return
        tracking_end = max(s.t + s.duration + TAIL_LENIENCY, s.t + s.duration / 2)
        nested = s.nested
        last_tick = None
        for n in nested:
            if n.kind == "tick":
                last_tick = n
        if last_tick is not None and last_tick.t > tracking_end:
            tracking_end = last_tick.t
            nested = [n for n in nested if n is not last_tick] + [last_tick]
        self.lazy_travel_time = tracking_end - s.t
        end_min = _div(self.lazy_travel_time, s.span_duration)
        if math.isnan(end_min) or math.isinf(end_min):
            end_min = 0.0
        if end_min % 2 >= 1:
            end_min = 1 - end_min % 1
        else:
            end_min %= 1
        head = s.stacked
        p = s.path.position_at(end_min)
        self.lazy_end = (head[0] + p[0], head[1] + p[1])
        cursor = head
        scaling = NORMALISED_RADIUS / s.radius
        count = len(nested)
        for i in range(1, count):
            obj = nested[i]
            target = obj.stacked
            move = (target[0] - cursor[0], target[1] - cursor[1])
            length = scaling * math.hypot(*move)
            required = ASSUMED_SLIDER_RADIUS
            if i == count - 1:
                lazy = (self.lazy_end[0] - cursor[0], self.lazy_end[1] - cursor[1])
                if math.hypot(*lazy) < math.hypot(*move):
                    move = lazy
                length = scaling * math.hypot(*move)
            elif obj.kind == "repeat":
                required = NORMALISED_RADIUS
            if length > required:
                k = (length - required) / length
                cursor = (cursor[0] + move[0] * k, cursor[1] + move[1] * k)
                length *= k
                self.lazy_travel += length
            if i == count - 1:
                self.lazy_end = cursor


def _angle(current, last, last_last):
    v1 = (last_last[0] - last[0], last_last[1] - last[1])
    v2 = (current[0] - last[0], current[1] - last[1])
    dot = v1[0] * v2[0] + v1[1] * v2[1]
    det = v1[0] * v2[1] - v1[1] * v2[0]
    return abs(math.atan2(det, dot))


# ---- evaluators ------------------------------------------------------------------------


def angle_acuteness(angle):
    return smoothstep(angle, RAD(140), RAD(40))


def angle_wideness(angle):
    return smoothstep(angle, RAD(40), RAD(140))


def agility_eval(cur):
    if cur.base.kind == "spinner":
        return 0.0
    cap = NORMALISED_DIAMETER * 1.2
    prev = cur.previous(0) if cur.index > 0 else None
    travel = prev.lazy_travel if prev is not None else 0
    distance = travel + cur.lazy_jump
    scaled = min(distance, cap) / cap
    d = scaled * 1000 / cur.adjusted_delta
    d *= power(cur.small_circle_bonus, 1.5)
    d *= 1 / (1 - power(0.2, cur.adjusted_delta / 1000))
    return d


def _overlap_factor(first, second):
    radius = first.base.radius
    distance = _dist(first.base.stacked, second.base.stacked)
    return clamp(1 - power(max(distance - radius, 0) / radius, 2), 0, 1)


def flow_eval(cur, with_sliders):
    last = cur.previous(0)
    if cur.base.kind == "spinner" or cur.index <= 1 or last.base.kind == "spinner":
        return 0.0
    last_last = cur.previous(1)
    curr_distance = cur.lazy_jump if with_sliders else cur.jump
    prev_distance = last.lazy_jump if with_sliders else last.jump
    curr_velocity = curr_distance / cur.adjusted_delta
    if last.base.kind == "slider" and with_sliders:
        curr_velocity = max(curr_velocity, (last.lazy_travel + cur.lazy_jump) / cur.adjusted_delta)
    prev_velocity = prev_distance / last.adjusted_delta
    flow = curr_velocity
    flow *= math.sqrt(cur.small_circle_bonus)
    flow *= 1 + min(0.25, power((max(cur.adjusted_delta, last.adjusted_delta) - min(cur.adjusted_delta, last.adjusted_delta)) / 50, 4))
    if cur.angle is not None and last.angle is not None:
        diff = abs(cur.angle - last.angle)
        adjusted = math.sin(diff / 2) * 180.0
        angular_velocity = adjusted / (cur.adjusted_delta * 0.1)
        flow *= 0.8 + math.sqrt(angular_velocity / 270.0)
    overlapped = 1.0
    if cur.index > 2:
        overlapped = 1 - _overlap_factor(cur, last) * _overlap_factor(cur, last_last) * _overlap_factor(last, last_last)
    if cur.angle is not None:
        flow += curr_velocity * angle_acuteness(cur.angle) * overlapped
    if max(prev_velocity, curr_velocity) != 0:
        if with_sliders:
            curr_velocity = curr_distance / cur.adjusted_delta
        dist_ratio = smoothstep(_div(abs(prev_velocity - curr_velocity), max(prev_velocity, curr_velocity)), 0, 1)
        buff = min(NORMALISED_DIAMETER * 1.25 / min(cur.adjusted_delta, last.adjusted_delta), abs(prev_velocity - curr_velocity))
        flow += buff * dist_ratio * overlapped * 0.52
    if cur.base.kind == "slider" and with_sliders:
        flow += cur.travel / cur.travel_time
    flow = power(flow, 1.45)
    return flow * smootherstep(curr_distance, 0, NORMALISED_RADIUS)


def _vector_angle_repetition(cur, prev):
    if cur.angle is None or prev.angle is None:
        return 1.0
    constant = 0.0
    for index in range(6):
        p = cur.previous(index)
        if p is None:
            break
        if max(cur.adjusted_delta, p.adjusted_delta) > 1.1 * min(cur.adjusted_delta, p.adjusted_delta):
            break
        if p.vector_angle is not None and cur.vector_angle is not None:
            diff = abs(cur.vector_angle - p.vector_angle)
            constant += math.cos(8 * min(RAD(11.25), diff))
    vector_repetition = power(min(_div(0.5, constant), 1), 2)
    stack_factor = smootherstep(cur.lazy_jump, 0, NORMALISED_DIAMETER)
    adjusted = math.cos(2 * min(RAD(45), abs(cur.angle - prev.angle) * stack_factor))
    base_nerf = 1 - 0.15 * angle_acuteness(prev.angle) * adjusted
    return power(base_nerf + (1 - base_nerf) * vector_repetition * 0.5 * stack_factor, 2)


def snap_eval(cur, with_sliders):
    last = cur.previous(0)
    if cur.base.kind == "spinner" or cur.index <= 1 or last.base.kind == "spinner":
        return 0.0
    last2 = cur.previous(2)
    radius, diameter = NORMALISED_RADIUS, NORMALISED_DIAMETER
    curr_distance = cur.lazy_jump if with_sliders else cur.jump
    curr_velocity = curr_distance / cur.adjusted_delta
    if last.base.kind == "slider" and with_sliders:
        curr_velocity = max(curr_velocity, (last.lazy_travel + cur.lazy_jump) / cur.adjusted_delta)
    prev_distance = last.lazy_jump if with_sliders else last.jump
    prev_velocity = prev_distance / last.adjusted_delta
    snap = curr_velocity
    snap *= _vector_angle_repetition(cur, last)
    if cur.angle is not None and last.angle is not None:
        curr_angle, last_angle = cur.angle, last.angle
        influence = min(curr_velocity, prev_velocity)
        acute = 0.0
        if max(cur.adjusted_delta, last.adjusted_delta) < 1.25 * min(cur.adjusted_delta, last.adjusted_delta):
            acute = angle_acuteness(curr_angle)
            acute *= 0.08 + 0.92 * (1 - min(acute, power(angle_acuteness(last_angle), 3)))
            acute *= influence * smootherstep(ms_to_bpm(cur.adjusted_delta, 2), 300, 400) * smootherstep(curr_distance, 0, diameter * 2)
        wide = angle_wideness(curr_angle)
        wide *= 0.25 + 0.75 * (1 - min(wide, power(angle_wideness(last_angle), 3)))
        scale = 1.45
        wide_curr = curr_distance / power(cur.adjusted_delta, scale)
        wide_prev = prev_distance / power(last.adjusted_delta, scale)
        if last.base.kind == "slider" and with_sliders:
            wide_curr = max(wide_curr, (last.lazy_travel + cur.lazy_jump) / power(cur.adjusted_delta, scale))
        wide *= min(wide_curr, wide_prev)
        if last2 is not None:
            distance = _dist(last2.base.stacked, last.base.stacked)
            if distance < 1:
                wide *= 1 - 0.55 * (1 - distance)
        snap += max(acute * 2.41, wide * 9.67)
        wiggle = (influence
                  * smootherstep(curr_distance, radius, diameter)
                  * power(reverse_lerp(curr_distance, diameter * 3, diameter), 1.8)
                  * smootherstep(curr_angle, RAD(110), RAD(60))
                  * smootherstep(prev_distance, radius, diameter)
                  * power(reverse_lerp(prev_distance, diameter * 3, diameter), 1.8)
                  * smootherstep(last_angle, RAD(110), RAD(60)))
        snap += wiggle * 1.02
    if max(prev_velocity, curr_velocity) != 0:
        if with_sliders:
            curr_velocity = curr_distance / cur.adjusted_delta
        dist_ratio = smoothstep(_div(abs(prev_velocity - curr_velocity), max(prev_velocity, curr_velocity)), 0, 1)
        buff = min(diameter * 1.25 / min(cur.adjusted_delta, last.adjusted_delta), abs(prev_velocity - curr_velocity))
        bonus = buff * dist_ratio
        bonus *= power(min(cur.adjusted_delta, last.adjusted_delta) / max(cur.adjusted_delta, last.adjusted_delta), 2)
        snap += bonus * 0.9
    if cur.base.kind == "slider" and with_sliders:
        slider_bonus = cur.travel / cur.travel_time
        snap += (slider_bonus if slider_bonus < 1 else power(slider_bonus, 0.75)) * 1.5
    snap *= cur.small_circle_bonus
    snap *= 1 / (1 - power(0.03, power(cur.adjusted_delta / 1000, 0.65)))
    return snap


def speed_eval(cur):
    if cur.base.kind == "spinner":
        return 0.0
    strain_time = cur.adjusted_delta
    feasibility = 1.0 - cur.doubletap_feasibility(cur.next(0))
    strain_time /= clamp(_div(strain_time, cur.window_great) / 0.93, 0.92, 1)
    bonus = 0.0
    if ms_to_bpm(strain_time) > 200:
        bonus = 0.75 * power((bpm_to_ms(200) - strain_time) / 40, 2)
    d = (1 + bonus) * 1000 / strain_time
    d *= 1 / (1 - power(0.3, cur.adjusted_delta / 1000))
    return d * feasibility


INT_MAX = 2147483647


class Island:
    def __init__(self, delta):
        self.delta = max(delta, MIN_DELTA_TIME)
        self.count = 1
        self.occurrences = 1

    def add(self, delta):
        if self.delta == INT_MAX:
            self.delta = max(delta, MIN_DELTA_TIME)
        self.count += 1

    def similar_polarity(self, other, eps):
        if self.count <= 1 or other.count <= 1:
            return False
        return abs(self.delta - other.delta) < eps and self.count % 2 == other.count % 2

    def almost_equals(self, other, eps):
        return abs(self.delta - other.delta) < eps and self.count == other.count


def _effective_difficulty(ratio):
    fraction = ratio - math.trunc(ratio)
    return 1.0 + 26.0 * min(0.5, smoothstep_bell(fraction))


def rhythm_eval(cur):
    if cur.base.kind == "spinner":
        return 0.0
    history_time_max = 5000
    total = 0.0
    eps = cur.window_great * 0.3
    island = Island(INT_MAX)
    previous_island = Island(INT_MAX)
    islands = []
    start_difficulty = 0.0
    first_switch = False
    count = min(cur.index, 32)
    start = 0
    while start < count - 2 and cur.start - cur.previous(start).start < history_time_max:
        start += 1
    prev = cur.previous(start)
    prev_prev = cur.previous(start + 1)
    for i in range(start, 0, -1):
        obj = cur.previous(i - 1)
        if obj.base.kind == "spinner":
            continue
        time_decay = (history_time_max - (cur.start - obj.start)) / history_time_max
        note_decay = (count - i) / count
        decay = min(note_decay, time_decay)
        delta_min = 1e-7
        curr_delta = max(obj.delta, delta_min)
        prev_delta = max(prev.delta, delta_min)
        difference = abs(prev_delta - curr_delta)
        if island.delta == INT_MAX:
            island = Island(int(curr_delta))
        ratio = max(prev_delta, curr_delta) / min(prev_delta, curr_delta)
        multiplier = clamp(2.0 - ratio / 8.0, 0.0, 1.0)
        window_penalty = clamp(_div(difference - eps, eps), 0, 1)
        if math.isnan(window_penalty):
            window_penalty = 0.0
        effective = _effective_difficulty(ratio) * window_penalty * multiplier
        if prev.base.kind == "slider":
            lazy_end_delta = obj.min_jump_time
            lazy_ratio = max(lazy_end_delta, curr_delta) / min(lazy_end_delta, curr_delta)
            real_end_delta = obj.last_end_delta
            real_ratio = max(real_end_delta, curr_delta) / min(real_end_delta, curr_delta)
            effective = min(min(_effective_difficulty(lazy_ratio), _effective_difficulty(real_ratio)), effective)
        if difference < eps:
            island.add(int(curr_delta))
        if first_switch:
            if difference > eps:
                if obj.base.kind == "slider":
                    effective *= 0.5
                if island.similar_polarity(previous_island, eps):
                    effective *= 0.5
                if max(prev_prev.delta, delta_min) > prev_delta + eps and prev_delta > curr_delta + eps:
                    effective *= 0.125
                if previous_island.count == island.count:
                    effective *= 0.5
                if prev_delta > curr_delta + eps:
                    effective *= 0.65
                found = False
                for existing in islands:
                    if existing.almost_equals(island, eps):
                        if previous_island.almost_equals(island, eps):
                            existing.occurrences += 1
                        p = logistic(island.delta, 58.33, 0.24, 2.75)
                        effective *= min(3.0 / existing.occurrences, power(1.0 / existing.occurrences, p))
                        found = True
                        break
                if not found and island.count > 0:
                    islands.append(island)
                effective *= 1 - prev.doubletap_feasibility(obj) * 0.75
                if island.count > 1:
                    total += math.sqrt(effective * start_difficulty) * decay
                else:
                    total += 0.7 * decay
                start_difficulty = effective
                if prev_delta + eps < curr_delta:
                    first_switch = False
                previous_island = island
                island = Island(int(curr_delta))
        elif prev_delta > curr_delta + eps:
            first_switch = True
            if obj.base.kind == "slider":
                effective *= 0.6
            if prev.base.kind == "slider":
                effective *= 0.6
            start_difficulty = effective
            island = Island(int(curr_delta))
        prev_prev = prev
        prev = obj
    total *= reverse_lerp(island.count, 22, 3)
    return math.sqrt(4 + total * 0.95) / 2.0


READING_WINDOW = 3000.0
DISTANCE_INFLUENCE = NORMALISED_DIAMETER * 1.5


def _time_nerf(delta):
    return clamp(2 - delta / (READING_WINDOW / 2), 0, 1)


def _visible_density(cur):
    total = 0.0
    o = cur.next(0)
    while o is not None:
        if o.start - cur.start > READING_WINDOW or cur.start < o.start - o.preempt:
            break
        total += o.opacity_at(cur.base.t, False) * _time_nerf(o.start - cur.start)
        o = o.next(0)
    return total


def _past_influence(cur):
    total = 0.0
    for i in range(cur.index):
        o = cur.previous(i)
        if o is None or cur.start - o.start > READING_WINDOW or o.start < cur.start - cur.preempt:
            break
        d = cur.opacity_at(o.base.t, False)
        d *= smootherstep(o.lazy_jump, 15, DISTANCE_INFLUENCE)
        d *= _time_nerf(cur.start - o.start)
        total += d
    return total


def _constant_angle_nerf(cur):
    constant = 0.0
    index = 0
    gap = 0.0
    prev0, prev1, prev2 = cur, None, None
    while gap < 2000:
        o = cur.previous(index)
        if o is None:
            break
        long_interval = 1 - reverse_lerp(o.adjusted_delta, 200, 2000)
        if o.angle is not None and cur.angle is not None:
            diff = abs(cur.angle - o.angle)
            alternating = math.pi
            if prev0.angle is not None and prev1 is not None and prev1.angle is not None and prev2 is not None and prev2.angle is not None:
                alternating = abs(prev1.angle - o.angle)
                alternating += abs(prev2.angle - prev0.angle)
                weight = 1.0
                weight *= reverse_lerp(min(o.angle, prev0.angle) * 180 / math.pi, 20, 5)
                weight *= reverse_lerp(max(o.angle, prev0.angle) * 180 / math.pi, 60, 120)
                alternating = lerp(math.pi, 0.1 * alternating, weight)
            stack = smootherstep(o.lazy_jump, 0, NORMALISED_RADIUS)
            constant += math.cos(3 * min(RAD(30), min(diff, alternating) * stack)) * long_interval
        gap = cur.start - o.start
        index += 1
        prev2, prev1, prev0 = prev1, prev0, o
    return clamp(_div(2, constant), 0.2, 1)


def reading_eval(cur, hidden):
    if cur.base.kind == "spinner" or cur.index == 0:
        return 0.0
    nxt = cur.next(0)
    velocity = max(1, cur.lazy_jump / cur.adjusted_delta)
    density = _visible_density(cur)
    past = _past_influence(cur)
    angle_nerf = _constant_angle_nerf(cur)
    # density
    future = math.sqrt(density)
    if nxt is not None:
        future *= smootherstep(nxt.lazy_jump, 15, DISTANCE_INFLUENCE)
    note_density = power(past + future, 1.7) * 0.4 * angle_nerf * velocity
    note_density = max(0, note_density - 2.5)
    note_density = power(note_density, 0.45) * 2.4
    # hidden
    hidden_difficulty = 0.0
    if hidden:
        preempt_factor = power(cur.preempt, 2.2) * 0.01
        density_factor = power(density + past, 3.3) * 3
        hidden_difficulty = (preempt_factor + density_factor) * angle_nerf * velocity * 0.01
        hidden_difficulty = power(hidden_difficulty, 0.4) * 0.28
        prev = cur.previous(0)
        if cur.lazy_jump == 0 and cur.opacity_at(prev.base.t, True) == 0 and prev.start > cur.start - cur.preempt:
            hidden_difficulty += 0.28 * 2500 / power(cur.adjusted_delta, 1.5)
    # preempt
    preempt = cur.preempt
    preempt_difficulty = power((500 - preempt + abs(preempt - 500)) / 2, 2.5) / 140000
    preempt_difficulty *= angle_nerf * velocity
    d = norm(1.5, preempt_difficulty, hidden_difficulty, note_density)
    d *= 1 / (1 - power(0.8, cur.adjusted_delta / 1000))
    return d


# ---- skills ---------------------------------------------------------------------------


class Aim:
    """Aim (VariableLengthStrainSkill)."""

    DECAY_WEIGHT = 0.9
    MAX_SECTION = 400

    def __init__(self, with_sliders):
        self.with_sliders = with_sliders
        self.object_difficulties = []
        self.current_strain = 0.0
        self.slider_strains = []
        self.section_peak = 0.0
        self.section_begin = 0.0
        self.section_end = 0.0
        self.max_stored = 11 / (1 - self.DECAY_WEIGHT)
        self.peaks = []       # (value, section length), kept sorted by value, highest first
        self._keys = []       # -value, for the sorted insert
        self.total_length = 0.0
        self.queued = []
        self.final_peak = None

    @staticmethod
    def _decay(ms):
        return power(0.2, ms / 1000)

    def _strain_at(self, cur):
        decay = self._decay(cur.adjusted_delta)
        self.current_strain *= decay
        self.current_strain += self._difficulty(cur) * (1 - decay)
        if cur.base.kind == "slider":
            self.slider_strains.append(self.current_strain)
        return self.current_strain

    def _difficulty(self, cur):
        snap = snap_eval(cur, self.with_sliders) * 70.9
        agility = agility_eval(cur) * 2.35
        flow = flow_eval(cur, self.with_sliders) * 242.0
        combined = norm(1.2, snap, agility)
        ratio = _div(flow, combined)
        if ratio == 0:
            p_snap = 0.0
        elif math.isnan(ratio):
            p_snap = 1.0
        else:
            p_snap = logistic_exp(-7.27 * math.log(ratio)) if ratio != math.inf else 0.0
        total = (combined * p_snap + flow * (1 - p_snap)) * 1.12
        total *= 0.985 + power(max(0, cur.od), 2) / 4000
        return total

    def _add_peak(self, peak):
        i = bisect.bisect_left(self._keys, -peak[0])
        self._keys.insert(i, -peak[0])
        self.peaks.insert(i, peak)

    def _save_peak(self, length):
        if self.final_peak is not None:
            i = self.peaks.index(self.final_peak)
            del self.peaks[i]
            del self._keys[i]
            self.final_peak = None
        peak = (self.section_peak, float(_round_half_even(length)))
        self._add_peak(peak)
        self.total_length += peak[1]
        while self.total_length > self.max_stored * self.MAX_SECTION:
            self.total_length -= self.peaks[-1][1]
            self.peaks.pop()
            self._keys.pop()

    def process(self, cur):
        self.object_difficulties.append(self._process(cur))

    def _process(self, cur):
        if cur.index == 0:
            self.section_begin = cur.start
            self.section_end = self.section_begin + self.MAX_SECTION
            self.section_peak = self._strain_at(cur)
            return self.section_peak
        # backfill
        while cur.start > self.section_end:
            self._save_peak(self.section_end - self.section_begin)
            self.section_begin = self.section_end
            if self.queued:
                strain, start_time = self.queued.pop(0)
                self.section_end = start_time + self.MAX_SECTION
                self.section_peak = self.current_strain * self._decay(self.section_begin - cur.previous(0).start)
                self.section_peak = max(self.section_peak, strain)
            else:
                self.section_end = self.section_begin + self.MAX_SECTION
                self.section_peak = self.current_strain * self._decay(self.section_begin - cur.previous(0).start)
        strain = self._strain_at(cur)
        if strain > self.section_peak:
            self.queued.clear()
            self._save_peak(cur.start - self.section_begin)
            self.section_begin = cur.start
            self.section_end = self.section_begin + self.MAX_SECTION
            self.section_peak = strain
        else:
            while self.queued and self.queued[-1][0] < strain:
                self.queued.pop()
            self.queued.append((strain, cur.start))
        return strain

    def current_peaks(self):
        if self.final_peak is None:
            self.final_peak = (self.section_peak, float(_round_half_even(self.section_end - self.section_begin)))
            self._add_peak(self.final_peak)
        return self.peaks

    def _reduced_peaks(self):
        strains = [p for p in self.current_peaks() if p[0] > 0]
        time = 0.0
        skip = 0
        while len(strains) > skip and time < 4000:
            value, length = strains[skip]
            added = 0.0
            while added < length:
                scale = math.log10(lerp(1, 10, clamp((time + added) / 4000, 0, 1)))
                strains.append((value * lerp(0.727, 1.0, scale), min(20, length - added)))
                added += 20
            time += length
            skip += 1
        rest = strains[skip:]
        rest.sort(key=lambda p: -p[0])  # stable
        return rest

    def difficulty_value(self):
        difficulty = 0.0
        time = 0.0
        w = self.DECAY_WEIGHT
        for value, length in self._reduced_peaks():
            start = time
            end = time + length / self.MAX_SECTION
            difficulty += value * (power(w, start) - power(w, end))
            time = end
        return difficulty / (1 - w)

    def count_top_weighted_strains(self, difficulty_value):
        if not self.object_difficulties:
            return 0.0
        top = difficulty_value * (1 - self.DECAY_WEIGHT)
        if top == 0:
            return float(len(self.object_difficulties))
        return sum(logistic(s / top, 0.88, 10, 1.1) for s in self.object_difficulties)

    def count_top_weighted_sliders(self, difficulty_value):
        if not self.slider_strains:
            return 0.0
        top = difficulty_value * (1 - self.DECAY_WEIGHT)
        if top == 0:
            return 0.0
        return sum(logistic(s / top, 0.88, 10, 1.1) for s in self.slider_strains)

    def difficult_sliders(self):
        if not self.slider_strains:
            return 0.0
        top = max(self.slider_strains)
        if top == 0:
            return 0.0
        return sum(logistic(s / top, 0.5, 12.0) for s in self.slider_strains)


def _round_half_even(x):
    """Math.Round as .NET does it by default (to even)."""
    return round(x)


class Harmonic:
    """HarmonicSkill."""

    SCALE = 1.0
    DECAY_EXPONENT = 0.9

    def __init__(self):
        self.object_difficulties = []
        self.weight_sum = 0.0

    def transformed(self, difficulties):
        return difficulties

    def difficulty_value(self):
        self.weight_sum = 0.0
        if not self.object_difficulties:
            return 0.0
        difficulty = 0.0
        ordered = sorted((v for v in self.transformed(self.object_difficulties) if v > 0), reverse=True)
        for index, value in enumerate(ordered):
            h = self.SCALE / (1 + index)
            weight = (1 + h) / (power(index, self.DECAY_EXPONENT) + 1 + h)
            self.weight_sum += weight
            difficulty += value * weight
        return difficulty

    def count_top_weighted(self, difficulty_value, midpoint=0.88, multiplier=10):
        if not self.object_difficulties or self.weight_sum == 0:
            return 0.0
        top = difficulty_value / self.weight_sum
        if top == 0:
            return 0.0
        return sum(logistic(d / top, midpoint, multiplier, 1.1) for d in self.object_difficulties)


class Speed(Harmonic):
    SCALE = 20.0

    def __init__(self):
        super().__init__()
        self.current_strain = 0.0
        self.slider_strains = []

    def process(self, cur):
        decay = power(0.3, cur.adjusted_delta / 1000)
        self.current_strain *= decay
        self.current_strain += speed_eval(cur) * (1 - decay) * 1.16
        total = self.current_strain * rhythm_eval(cur)
        if cur.base.kind == "slider":
            self.slider_strains.append(total)
        self.object_difficulties.append(total)

    def relevant_count(self):
        if not self.object_difficulties:
            return 0.0
        top = max(self.object_difficulties)
        if top == 0:
            return 0.0
        return sum(logistic(s / top, 0.5, 12.0) for s in self.object_difficulties)

    def count_top_weighted_sliders(self, difficulty_value):
        if not self.slider_strains or self.weight_sum == 0:
            return 0.0
        top = difficulty_value / self.weight_sum
        if top == 0:
            return 0.0
        return sum(logistic(s / top, 0.88, 10, 1.1) for s in self.slider_strains)


class Reading(Harmonic):
    def __init__(self, hidden):
        super().__init__()
        self.hidden = hidden
        self.current_strain = 0.0
        self.reduced_count = 0.0
        self.reduced_until = None

    def process(self, cur):
        decay = power(0.8, cur.delta / 1000)
        self.current_strain *= decay
        d = reading_eval(cur, self.hidden)
        d *= 0.825 + power(max(0, cur.od), 2.2) / 1125.0
        self.current_strain += d * (1 - decay) * 2.5
        if self.reduced_until is None:
            self.reduced_until = cur.start + 60000
        if cur.start <= self.reduced_until:
            self.reduced_count += 1
        self.object_difficulties.append(self.current_strain)

    def transformed(self, difficulties):
        out = [v for v in difficulties if v > 0]
        n = int(min(len(out), self.reduced_count))
        for i in range(n):
            scale = math.log10(lerp(1, 10, clamp(i / self.reduced_count, 0, 1)))
            out[i] *= lerp(0.0, 1.0, scale)
        return out


# ---- the calculator ---------------------------------------------------------------------


def difficulty_to_performance(difficulty):
    return 4.0 * power(difficulty, 3)


def sum_cognition(reading, flashlight):
    if reading <= 0:
        return flashlight
    if flashlight <= 0:
        return reading
    return norm(PERFORMANCE_NORM_EXPONENT, reading, flashlight * clamp(flashlight / reading, 0.25, 1.0))


def flashlight_eval(cur, hidden_any, hidden_fades_notes):
    """FlashlightEvaluator.EvaluateDifficultyOf"""
    b = cur.base
    if b.kind == "spinner":
        return 0.0
    max_opacity_bonus, hidden_bonus = 0.4, 0.2
    min_velocity, slider_multiplier, min_angle_multiplier = 0.5, 1.3, 0.2
    scaling = 52.0 / b.radius
    small_dist_nerf = 1.0
    cumulative = 0.0
    difficulty = 0.0
    last = cur
    angle_repeats = 0.0
    for i in range(min(cur.index, 10)):
        other = cur.previous(i)
        ob = other.base
        cumulative += last.adjusted_delta
        if ob.kind != "spinner":
            jump = _dist(b.stacked, ob.stacked_end)
            if i == 0:
                small_dist_nerf = min(1.0, jump / 75.0)
            stack_nerf = min(1.0, (other.lazy_jump / scaling) / 25.0)
            opacity_bonus = 1.0 + max_opacity_bonus * (1.0 - cur.opacity_at(ob.t, hidden_fades_notes))
            difficulty += stack_nerf * opacity_bonus * scaling * jump / cumulative
            if other.angle is not None and cur.angle is not None and abs(other.angle - cur.angle) < 0.02:
                angle_repeats += max(1.0 - 0.1 * i, 0.0)
        last = other
    difficulty = power(small_dist_nerf * difficulty, 2)
    if hidden_any:
        difficulty *= 1.0 + hidden_bonus
    difficulty *= min_angle_multiplier + (1.0 - min_angle_multiplier) / (angle_repeats + 1.0)
    slider_bonus = 0.0
    if b.kind == "slider":
        pixel_travel = cur.lazy_travel / scaling
        slider_bonus = power(max(0.0, pixel_travel / cur.travel_time - min_velocity), 0.5)
        slider_bonus *= pixel_travel
        if b.repeats > 0:
            slider_bonus /= b.repeats + 1
    return difficulty + slider_bonus * slider_multiplier


class Flashlight:
    """Skills/Flashlight.cs on StrainSkill: the peak strain of each 400 ms section, summed."""

    SECTION = 400

    def __init__(self, hidden_any, hidden_fades_notes, total_objects):
        self.hidden_any = hidden_any
        self.hidden_fades_notes = hidden_fades_notes
        self.total_objects = total_objects
        self.current_strain = 0.0
        self.peaks = []
        self.section_peak = 0.0
        self.section_end = 0.0

    @staticmethod
    def _decay(ms):
        return power(0.15, ms / 1000)

    def process(self, cur):
        if cur.index == 0:
            self.section_end = math.ceil(cur.start / self.SECTION) * self.SECTION
        while cur.start > self.section_end:
            self.peaks.append(self.section_peak)
            # the strain the section starts from: what is left of the last object's
            self.section_peak = self.current_strain * self._decay(self.section_end - cur.previous(0).start)
            self.section_end += self.SECTION
        self.current_strain *= self._decay(cur.delta)
        d = flashlight_eval(cur, self.hidden_any, self.hidden_fades_notes)
        d *= 0.985 + power(max(0, cur.od), 2) / 4000
        self.current_strain += d * 0.058
        self.section_peak = max(self.current_strain, self.section_peak)

    def difficulty_value(self):
        n = self.total_objects
        total = sum(self.peaks) + self.section_peak
        return total * (0.7 + 0.1 * min(1.0, n / 200.0) + (0.2 * min(1.0, (n - 200) / 200.0) if n > 200 else 0.0))


def flashlight_to_performance(difficulty):
    return 25 * power(difficulty, 2)


def calculate(playable):
    """The difficulty attributes of a playable beatmap (see beatmap.Playable)."""
    objs = playable.objects
    counts = dict(
        circles=sum(1 for o in objs if o.kind == "circle"),
        sliders=sum(1 for o in objs if o.kind == "slider"),
        spinners=sum(1 for o in objs if o.kind == "spinner"),
    )
    attrs = dict(
        version=DIFFICULTY_VERSION, star_rating=0.0, aim=0.0, speed=0.0, reading=0.0, slider_factor=1.0,
        aim_difficult_slider_count=0.0, speed_note_count=0.0, aim_difficult_strain_count=0.0, speed_difficult_strain_count=0.0,
        reading_difficult_note_count=0.0, aim_top_weighted_slider_factor=0.0, speed_top_weighted_slider_factor=0.0,
        max_combo=playable.max_combo(), hit_circle_count=counts["circles"], slider_count=counts["sliders"], spinner_count=counts["spinners"],
    )
    if not objs:
        return attrs
    rate = playable.rate
    dhos = []
    for i in range(1, len(objs)):
        dhos.append(DHO(objs[i], objs[i - 1], rate, dhos, len(dhos), playable.windows.great))
    aim = Aim(True)
    aim_no_sliders = Aim(False)
    speed = Speed()
    hd = playable.mods.get("HD")
    reading = Reading(hd is not None and not hd.get("only_fade_approach_circles"))
    flashlight = Flashlight(hd is not None, hd is not None and not hd.get("only_fade_approach_circles"), len(objs)) if "FL" in playable.mods else None
    for d in dhos:
        aim.process(d)
        aim_no_sliders.process(d)
        speed.process(d)
        reading.process(d)
        if flashlight:
            flashlight.process(d)

    aim_value = aim.difficulty_value()
    aim_ns_value = aim_no_sliders.difficulty_value()
    speed_value = speed.difficulty_value()
    reading_value = reading.difficulty_value()

    aim_strain_count = aim.count_top_weighted_strains(aim_value)
    speed_strain_count = speed.count_top_weighted(speed_value)
    reading_note_count = reading.count_top_weighted(reading_value, 1.15, 5)
    speed_notes = speed.relevant_count()
    ns_slider_count = aim_no_sliders.count_top_weighted_sliders(aim_ns_value)
    ns_strain_count = aim_no_sliders.count_top_weighted_strains(aim_ns_value)
    aim_slider_factor = ns_slider_count / max(1, ns_strain_count - ns_slider_count)
    speed_slider_count = speed.count_top_weighted_sliders(speed_value)
    speed_slider_factor = speed_slider_count / max(1, speed_strain_count - speed_slider_count)

    aim_rating = power(aim_value, 0.63) * 0.02275
    aim_ns_rating = power(aim_ns_value, 0.63) * 0.02275
    slider_factor = aim_ns_rating / aim_rating if aim_value > 0 else 1.0
    speed_rating = math.sqrt(speed_value) * 0.0675
    reading_rating = math.sqrt(reading_value) * 0.0675

    flashlight_rating = math.sqrt(flashlight.difficulty_value()) * 0.0675 if flashlight else None
    base = norm(PERFORMANCE_NORM_EXPONENT, difficulty_to_performance(aim_rating), difficulty_to_performance(speed_rating),
                sum_cognition(difficulty_to_performance(reading_rating), flashlight_to_performance(flashlight_rating) if flashlight else 0.0))
    attrs.update(
        star_rating=(base * PERFORMANCE_BASE_MULTIPLIER) ** (1 / 3) if base > 0 else 0.0,
        aim=aim_rating, speed=speed_rating, reading=reading_rating, slider_factor=slider_factor,
        aim_difficult_slider_count=aim.difficult_sliders(), speed_note_count=speed_notes,
        aim_difficult_strain_count=aim_strain_count, speed_difficult_strain_count=speed_strain_count,
        reading_difficult_note_count=reading_note_count, aim_top_weighted_slider_factor=aim_slider_factor,
        speed_top_weighted_slider_factor=speed_slider_factor, flashlight=flashlight_rating,
    )
    return attrs
