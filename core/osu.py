"""Reads an osu! beatmap file (.osu), osu!standard only.

Carried over from the project's earlier replay script.
"""


def decode_osu(data):
    """the text of a .osu file's bytes (UTF-8, with or without a byte-order mark)"""
    return data.decode("utf-8-sig", "replace")


def read_osu(text):
    """-> dict with the map's difficulty settings and its hit objects.

    Each object has x, y, t (ms), kind (circle / slider / spinner / other) and
    newcombo. Sliders also carry their path, repeats, length, end time and
    velocity; spinners their end time.
    """
    sec = None
    d = {}
    tps = []
    objs = []
    ver = 14
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("osu file format v"):
            try:
                ver = int(line.split("v")[-1])
            except ValueError:
                pass
        if not line or line.startswith("//"):
            continue
        if line.startswith("["):
            sec = line[1:-1]
            continue
        if sec in ("General", "Difficulty") and ":" in line:
            k, v = line.split(":", 1)
            d[k.strip()] = v.strip()
        elif sec == "TimingPoints":
            p = line.split(",")
            if len(p) >= 2:
                uninherited = (p[6].strip() == "1") if len(p) > 6 else float(p[1]) > 0
                tps.append((float(p[0]), float(p[1]), uninherited))
        elif sec == "HitObjects":
            p = line.split(",")
            x, y, t, typ = float(p[0]), float(p[1]), int(float(p[2])), int(p[3])
            kind = "circle" if typ & 1 else "slider" if typ & 2 else "spinner" if typ & 8 else "other"
            o = dict(x=x, y=y, t=t, kind=kind, newcombo=bool(typ & 4))
            if typ & 2:
                o["slides"] = int(p[6])
                o["length"] = float(p[7]) if len(p) > 7 else 0.0
                pts = p[5].split("|")[1:]
                last = pts[-1].split(":") if pts else [x, y]
                o["endpos"] = (float(last[0]), float(last[1])) if o["slides"] % 2 == 1 else (x, y)
                o["ctype"] = p[5].split("|")[0]
                o["cpts"] = [(x, y)] + [(float(a.split(":")[0]), float(a.split(":")[1]))
                                        for a in pts if ":" in a]
            if typ & 8:
                o["end"] = int(p[5])
            objs.append(o)
    OD = float(d.get("OverallDifficulty", 5))
    AR = float(d.get("ApproachRate", OD))
    CS = float(d.get("CircleSize", 5))
    SM = float(d.get("SliderMultiplier", 1.4))
    SL = float(d.get("StackLeniency", 0.7))
    # slider end times and velocities
    tps.sort(key=lambda z: z[0])
    uninh = [z for z in tps if z[2]]
    for o in objs:
        if o["kind"] != "slider":
            continue
        bl = next((z[1] for z in reversed(uninh) if z[0] <= o["t"]), uninh[0][1] if uninh else 500)
        sv = 1.0
        for z in tps:
            if z[0] > o["t"]:
                break
            if not z[2] and z[1] < 0:
                sv = max(0.1, min(10, -100 / z[1]))
            elif z[2]:
                sv = 1.0
        o["end"] = o["t"] + o["length"] / (SM * 100 * sv) * bl * o["slides"]
        o["sv"] = sv
        o["sm"] = SM
        o["vel"] = SM * 100 * sv / bl if bl > 0 else 0
    return dict(OD=OD, AR=AR, CS=CS, SL=SL, ver=ver, objs=objs,
                TR=float(d.get("SliderTickRate", 1) or 1))


def apply_mods(beatmap, mods):
    """-> (OD, AR, CS, rate, hard_rock) of the map as played with these mods.

    `mods` is {acronym: settings}, as core.osr.mods() returns.
    """
    OD, AR, CS = beatmap["OD"], beatmap["AR"], beatmap["CS"]
    if "DA" in mods:
        s = mods["DA"]
        OD = s.get("overall_difficulty", OD)
        AR = s.get("approach_rate", AR)
        CS = s.get("circle_size", CS)
    # The numbers a mod changes a map by are the game's, kept in one place for the whole core
    # (game_rules.py, tied to the lazer release they were read at). None is written here.
    import game_rules as G

    if "HR" in mods:
        hr = G.HARD_ROCK
        OD = min(hr["cap"], OD * hr["od"])
        AR = min(hr["cap"], AR * hr["ar"])
        CS = min(hr["cap"], CS * hr["cs"])
    if "EZ" in mods:
        OD *= G.EASY["od"]
        AR *= G.EASY["ar"]
        CS *= G.EASY["cs"]
    rate = 1.0
    for a, default in (("DT", G.DOUBLE_TIME_RATE), ("NC", G.DOUBLE_TIME_RATE), ("HT", G.HALF_TIME_RATE), ("DC", G.HALF_TIME_RATE)):
        if a in mods:
            rate = mods[a].get("speed_change", default)
    return OD, AR, CS, rate, ("HR" in mods)
