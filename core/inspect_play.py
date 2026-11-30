"""Everything the app's Play inspector shows for one play.

    inspect_play(osr_bytes, osu_bytes) -> {
        'header':  the play's header, as judge.py gives it
        'map':     the map as played: rate, circle radius, AR/OD/CS, preempt
        'objects': one per object of the map, for drawing: where and when it
                   is, and a slider's path
        'notes':   per note, what happened in the play (judge.py's fields)
        'facts':   per note, the map-side measurements (mapnotes.py's fields)
        'frames':  the cursor: [time, x, y, keys] as the replay recorded it
        'presses': every key press: [time, x, y, key (1 or 2), time released]
    }

Times in 'objects', 'frames' and 'presses' are in the map's own milliseconds
(as in the .osu file); divide by map['rate'] for real time. Positions are in
osu! pixels (512 x 384), after stacking and the Hard Rock flip.

This file belongs to the app side. It only arranges what judge.py and
mapnotes.py work out; it decides nothing about a play itself.
Standard library only.
"""
import judge
import mapnotes
import osr

LEFT = 1 | 4   # mouse 1 or key 1
RIGHT = 2 | 8  # mouse 2 or key 2
PATH_STEP_PX = 6.0  # a slider's path is thinned to about this spacing


def _thin(points):
    """A slider path with fewer points, still close enough to draw."""
    out = [points[0]]
    for p in points[1:-1]:
        if abs(p[0] - out[-1][0]) + abs(p[1] - out[-1][1]) >= PATH_STEP_PX:
            out.append(p)
    if len(points) > 1:
        out.append(points[-1])
    return [[round(x, 1), round(y, 1)] for x, y in out]


def _objects(prepared):
    mp = prepared["mp"]
    out = []
    for o in prepared["objs"]:
        x, y = o.get("sx", o["x"]), o.get("sy", o["y"])
        item = {"i": o["idx"], "kind": o["kind"], "t": o["t"], "end": o.get("end", o["t"]), "x": round(x, 1), "y": round(y, 1)}
        if o["kind"] == "slider":
            path, events, (tail_t, _), span = mapnotes.slider_events(o, mp["TR"], mp["ver"])
            slides = max(1, o["slides"])
            item["end"] = o["t"] + span * slides
            item["slides"] = slides
            item["path"] = _thin(path[0])
            item["ticks"] = [[round(t, 1), [round(v, 1) for v in mapnotes.ball(path, o, span, t)], kind] for t, _, kind in events]
            item["tail_t"] = round(tail_t, 1)
        out.append(item)
    return out


def _presses(frames):
    """Key presses from the cursor frames: when and where each key went down, and when it came up."""
    out = []
    held = {1: None, 2: None}
    last_t = frames[-1][0] if frames else 0
    before = 0
    for t, x, y, keys in frames:
        for key, mask in ((1, LEFT), (2, RIGHT)):
            was, now = bool(before & mask), bool(keys & mask)
            if now and not was:
                held[key] = len(out)
                out.append([t, round(x, 1), round(y, 1), key, last_t])
            elif was and not now and held[key] is not None:
                out[held[key]][4] = t
                held[key] = None
        before = keys
    return out


def inspect_map(osu_bytes, mods, settings=""):
    """A map under a mod combination with no play: the same shape as inspect_play, with nothing played
    (no notes, cursor or presses). mods as the core takes them: text ("HDDT") or lazer's list."""
    measured = mapnotes.map_notes(osu_bytes, mods, settings)
    text = osu_bytes.decode("utf-8-sig", errors="replace").replace("\r\n", "\n").replace("\r", "\n")
    prepared = mapnotes.prep(text, mapnotes.mods_dict(measured["key"][1], measured["key"][2]))
    info = dict(measured["map"])
    info.update(rate=prepared["rate"], radius_px=round(prepared["radius"], 3), preempt_ms=round(prepared["preempt"], 1), hard_rock=bool(prepared["hr"]))
    header = {"judged": True, "map_only": True, "reasons": [], "key_mods": measured["key"][1], "key_settings": measured["key"][2], "rate": prepared["rate"]}
    return {"header": header, "map": info, "objects": _objects(prepared), "notes": [], "facts": measured["notes"], "frames": [], "presses": []}


def inspect_play(osr_bytes, osu_bytes, policy=None):
    """policy: the release's mods.json, as judge_play takes it."""
    judged = judge.judge_play(osr_bytes, osu_bytes, policy)
    header = judged["header"]
    if not header.get("judged"):
        return {"header": header, "map": None, "objects": [], "notes": [], "facts": [], "frames": [], "presses": []}
    mods, settings = header["key_mods"], header["key_settings"]
    measured = mapnotes.map_notes(osu_bytes, mods, settings)
    text = osu_bytes.decode("utf-8-sig", errors="replace").replace("\r\n", "\n").replace("\r", "\n")
    prepared = mapnotes.prep(text, mapnotes.mods_dict(measured["key"][1], measured["key"][2]))
    frames = [[t, round(x, 1), round(y, 1), k] for t, x, y, k in osr.frames(osr.read_osr(osr_bytes))]
    info = dict(measured["map"])
    info.update(rate=prepared["rate"], radius_px=round(prepared["radius"], 3), preempt_ms=round(prepared["preempt"], 1), hard_rock=bool(prepared["hr"]))
    return {
        "header": header,
        "map": info,
        "objects": _objects(prepared),
        "notes": judged["notes"],
        "facts": measured["notes"],
        "frames": frames,
        "presses": _presses(frames),
    }
