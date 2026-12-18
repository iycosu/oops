"""The oO!ps scoring core as a command the desktop app runs.

    oops-core version
    oops-core judge --replay <file> --map <file> [--notes]
    oops-core judge-many --list <file>
    oops-core inspect --replay <file> --map <file>
    oops-core pp-many --list <file>
    oops-core score-many --list <file> --cache <folder>
    oops-core levels --plays <file> --cache <folder>
    oops-core map --map <file> --mods <lazer's mods as JSON> --cache <folder>
    oops-core skill-stats --input <file>
    oops-core trend --input <file>
    oops-core reference-check --reference <folder> --maps <folder>

It prints one line of JSON and exits. `{"ok": true, ...}` on success;
`{"ok": false, "error": "..."}` with exit code 1 when the command itself
could not run (a file missing, a bad argument). A play that can't be judged
is still a success: its header says `judged: false` and why.

The app ships this packed into a small program, so players never install
Python. Judging and pp need the standard library only; the model's scoring
(score-many, levels, map) needs numpy.

Every number of the model comes from the release folder beside this file
(release/<name>/*.json). Nothing of a fit is written into code here.
"""
import argparse
import os
import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # so `judge` is found when run as a plain script

CLI_VERSION = 2
PINNED_RELEASE = "fit-v16"  # the model release this build of the app uses: a folder name under release/


def release_folder():
    """Where the pinned release's files are: beside this file, also inside the packed program."""
    base = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
    return base / "release" / PINNED_RELEASE


_release = None


def release():
    """The pinned release, loaded once per run."""
    global _release
    if _release is None:
        import oops

        _release = oops.load_release(str(release_folder()))
    return _release


def stamp():
    """What every stored result is kept under: a change in any part means score again."""
    import numpy
    import oops

    rel = release()
    return {"model": rel["model"], "core_version": oops.CORE_VERSION, "format_version": oops.FORMAT_VERSION, "numpy_major": int(numpy.__version__.split(".")[0])}


def stamp_text(st=None):
    st = st or stamp()
    return f'{st["model"]} / core {st["core_version"]} / format {st["format_version"]} / numpy {st["numpy_major"]}'


def entry_file(cache, key):
    """Where a map entry is kept: one compressed file per map and mod combination, under the stamp."""
    import hashlib

    st = stamp()
    folder = f'{st["model"]}-{st["core_version"]}-f{st["format_version"]}-np{st["numpy_major"]}'.replace(" ", "")
    name = hashlib.sha256(json.dumps(list(key), separators=(",", ":")).encode()).hexdigest()[:40]
    return Path(cache) / folder / name[:2] / f"{name}.json.gz"


def load_entry(cache, key):
    import gzip

    f = entry_file(cache, key)
    if not f.is_file():
        return None
    try:
        with gzip.open(f, "rt", encoding="utf-8") as h:
            entry = json.load(h)
        return entry if list(entry.get("key") or []) == list(key) else None
    except Exception:  # noqa: BLE001 - a damaged cache file is made again
        return None


def forget_old_caches(cache):
    """Remove the map entries other models and core versions left in the cache folder. They are kept under the
    stamp that made them and never read again once the stamp moves, so without this every model update leaves
    its whole folder behind (some 50 to 200 KB for each map played). Only folders named like a stamp
    (<model>-<core version>-f<format>-np<numpy>) are touched. Returns how many went."""
    import re
    import shutil

    root = Path(cache)
    now = entry_file(cache, ["", "", ""]).parent.parent.name
    gone = 0
    try:
        folders = [d for d in root.iterdir() if d.is_dir()]
    except OSError:
        return 0
    for d in folders:
        if d.name != now and re.fullmatch(r".+-\d+\.\d+\.\d+-f\d+-np\d+", d.name):
            shutil.rmtree(d, ignore_errors=True)
            gone += 0 if d.exists() else 1
    return gone


def tables_file(cache):
    """One file with every cached map's 'expected' table (what levels needs of a map), under the same stamp as the entries."""
    return entry_file(cache, ["", "", ""]).parent.parent / "levels-tables.json.gz"


def load_tables(cache):
    import gzip

    try:
        with gzip.open(tables_file(cache), "rt", encoding="utf-8") as h:
            got = json.load(h)
        return got if isinstance(got, dict) else {}
    except Exception:  # noqa: BLE001 - missing or damaged: it is made again from the map entries
        return {}


def save_tables(cache, tables):
    import gzip
    import os

    f = tables_file(cache)
    try:
        f.parent.mkdir(parents=True, exist_ok=True)
        tmp = f.with_name(f.name + f".{os.getpid()}.tmp")
        with gzip.open(tmp, "wt", encoding="utf-8", compresslevel=1) as h:
            json.dump(tables, h, separators=(",", ":"))
        os.replace(tmp, f)  # whole or not at all
    except OSError:
        pass  # only a shortcut: the levels are right without it


def save_entry(cache, entry):
    import gzip
    import os

    f = entry_file(cache, entry["key"])
    f.parent.mkdir(parents=True, exist_ok=True)
    tmp = f.with_name(f.name + f".{os.getpid()}.tmp")
    with gzip.open(tmp, "wt", encoding="utf-8", compresslevel=6) as h:
        json.dump(clean(entry), h, separators=(",", ":"))
    os.replace(tmp, f)  # whole or not at all, also with two programs writing at once


def map_summary(entry):
    """The small part of a map entry the app keeps in its database (the tables and per-note lists stay in the cache file)."""
    keep = ("key", "scored", "reasons", "error", "map", "map_level", "map_level_low_confidence", "claimed", "counts", "model", "core_version")
    return {k: entry[k] for k in keep if k in entry}


def map_entry(cache, osu_bytes, mods, settings=""):
    """A map's entry from the cache, or scored now and kept. Returns (entry, whether it was made now)."""
    import oops

    key = list(oops.map_key(osu_bytes, mods, settings))
    entry = load_entry(cache, key)
    if entry is not None:
        return entry, False
    entry = oops.score_map(osu_bytes, key[1], key[2], release())
    if entry.get("key"):
        save_entry(cache, entry)
    return entry, True


def score_many(items, cache):
    """Judge and value each play. One answer per play: {"id", "header", "map_key", "boards"} (no per-note lists:
    those are made again when a play is opened), plus the summaries of the maps scored on the way."""
    import oops

    rel = release()
    results, maps = [], {}
    for item in items:
        try:
            osr_bytes = Path(item["replay"]).read_bytes()
            osu_bytes = Path(item["map"]).read_bytes()
            # The map's key comes from the replay's own mods (the core's replay_key: no judging, a few
            # thousandths of a second). A play whose map is in the cache never loads the map side at all.
            entry = None
            key = oops.replay_key(osr_bytes, osu_bytes)
            if key is not None:
                entry, _ = map_entry(cache, osu_bytes, key[1], key[2])
            got = oops.score_play(osr_bytes, osu_bytes, rel, map_entry=entry if entry and entry.get("key") else None, notes=True)
            # the prediction call reads the judged play again later (the own numbers, played less predicted): six
            # fields per note are kept beside the map entries, so no replay is judged twice for it
            save_judged(cache, item["id"], got)
            if entry is not None and entry.get("key"):
                maps[json.dumps(entry["key"])] = map_summary(entry)
            # "stats" is the core's small block of counts and sums for the skill pages; the app stores it and never reads inside it
            results.append({"id": item["id"], "header": got["header"], "map_key": got.get("map_key"), "boards": got.get("boards") or {}, "stats": got.get("stats")})
        except Exception as e:  # noqa: BLE001 - one bad play must not stop the rest
            results.append({"id": item.get("id"), "error": f"{type(e).__name__}: {e}"[:300]})
    return {"stamp": stamp(), "results": results, "maps": list(maps.values())}


def trainer_summary(entry):
    """The few numbers of a map entry the trainer chooses by: the map's level on each board, the boards a full play
    would not count on, the boards whose level is marked low confidence, and (when the release gives them) the
    numbers for how alike two maps are, as the core gives them."""
    if not entry.get("scored"):
        return {"scored": False, "reasons": list(entry.get("reasons") or [])}
    counts = entry.get("counts") or {}
    low = entry.get("map_level_low_confidence") or {}
    out = {
        "scored": True,
        "lv": {b: round(float(v), 1) for b, v in (entry.get("map_level") or {}).items() if v is not None},
        "no": sorted(b for b, c in counts.items() if not c),
        "lc": sorted(b for b, c in low.items() if c),
    }
    if entry.get("alike"):
        out["alike"] = entry["alike"]  # kept unchanged: the release's rule (boards.json map_alike) is applied to exactly these
    return out


# ---------------------------------------------------------------- the prediction call (core 1.0.24, oops.predict and its four companions)
#
# The app's side of it, decided by iyc on 2026-12-17 (project doc "round 15, iyc's decisions"):
#   - the stored history is walked forward in blocks: each block's plays are predicted with own numbers made
#     only from the plays before it. No play is ever predicted with own numbers sized on that same play.
#   - library maps are predicted on demand, for a trainer's candidates only.
#   - an earlier attempt is a complete, judged play of the same map and mods, and nothing else.
# Nothing here works a number out: every figure is the core's. Which plays the own numbers are sized on is the
# model's to say (round 15, point 1): these commands use the plays they are given, in the order given.

# The background work's switch and sizes. They are the model session's, measured on the 13 players of fit v16
# on 2026-12-17 (fit v17 step 1, own-window.txt; project doc "round 15, the model session's first answer"):
#   own_plays     the own numbers are made from the latest 600 complete plays: they predict as all plays do
#                 (accuracy 3.435 points off against 3.438), in under half a GB of memory; 300 start to cost
#   remake_after  made again every 25 new plays, and
#   block         the history walked in blocks of 25: each halving of the block still gained a little
#   min_earlier   a play with fewer than 50 complete plays before it gets no prediction (a proposal, not measured)
PREDICTION = {"on": True, "own_plays": 600, "remake_after": 25, "block": 25, "min_earlier": 50}

# The usual range of the player's shape per skill board: second lowest to second highest of the 13 players of
# fit v16, each shape made as the app makes it (the core's player_shape on the latest 600 complete plays).
# Measured by the model session on 2026-12-17 (fit v17 step 2, shape-range.txt; project doc "round 17, the
# model session's first answer"). Release fit-v16 is frozen, so iyc decided (16:55) that the app takes the
# seven pairs from that page for this release only. From the next core on they are in boards.json as
# shape_range, made again with every release, and this table is not read.
SHAPE_RANGE_FIT_V16 = {
    "Aim": [0.83, 1.07], "Cursor control": [0.88, 1.05], "Speed": [0.94, 1.11], "Streams": [1.06, 1.70],
    "Spaced streams": [0.97, 1.63], "Finger control": [0.89, 1.00], "Reading": [0.87, 1.03],
}
# iyc 2026-12-17 16:55: the band is shown where the board's misses expected for this player are at least 50
SHAPE_RANGE_MIN_MISSES = 50


def shape_range(folder_name, boards):
    """The usual range of the shape for the release in use: {"boards": {board: [low, high]}, "min_misses_expected",
    "from": what it rests on, in words}, or None for a release that has none."""
    ranges = boards.get("shape_range")
    if isinstance(ranges, dict) and isinstance(ranges.get("boards"), dict):
        return {"boards": ranges["boards"], "min_misses_expected": ranges.get("min_misses_expected", SHAPE_RANGE_MIN_MISSES), "from": ranges.get("from")}
    if folder_name == "fit-v16":
        return {"boards": SHAPE_RANGE_FIT_V16, "min_misses_expected": SHAPE_RANGE_MIN_MISSES, "from": "release fit-v16, 13 players, latest 600 plays"}
    return None


JUDGED_FIELDS = ("note_idx", "judgement", "hit_err_ms", "reached", "tail_dropped", "ticks_missed")  # what oops._pred_play reads of a judged play


def judged_file(cache, play_id):
    """Where a judged play is kept: under the stamp, like the map entries, so a new model starts clean."""
    import hashlib

    name = hashlib.sha256(str(play_id).encode()).hexdigest()[:40]
    return entry_file(cache, ["", "", ""]).parent.parent / "judged" / name[:2] / f"{name}.json.gz"


def save_judged(cache, play_id, got):
    """Keep the six fields of a judged play the prediction call reads. A play with no map key or no notes
    (unreadable, another ruleset) keeps nothing. Never stops the judging: a file that can't be written is
    made again from the replay when it is wanted."""
    import gzip

    notes = got.get("notes") or {}
    if not got.get("map_key") or not isinstance(notes, dict) or not notes.get("note_idx"):
        return False
    try:
        f = judged_file(cache, play_id)
        f.parent.mkdir(parents=True, exist_ok=True)
        part = f.with_suffix(f".{os.getpid()}.part")
        with gzip.open(part, "wt", encoding="utf-8", compresslevel=6) as h:
            json.dump(clean({"id": play_id, "map_key": list(got["map_key"]), "notes": {k: notes[k] for k in JUDGED_FIELDS}}), h, separators=(",", ":"))
        os.replace(part, f)
        return True
    except Exception:  # noqa: BLE001
        return False


def load_judged(cache, play_id):
    import gzip

    try:
        with gzip.open(judged_file(cache, play_id), "rt", encoding="utf-8") as h:
            kept = json.load(h)
        return kept if kept.get("id") == play_id and set(JUDGED_FIELDS) <= set(kept.get("notes") or {}) else None
    except Exception:  # noqa: BLE001 - missing or damaged: made again
        return None


def prediction_play(item, cache, rel):
    """One play as the prediction call takes it: {"map_entry", "judged", "played_ts"}, or None with the reason.
    item: {"id", "replay": <file>, "map": <file>, "played_ts"}. The judged play and the map entry come from the
    cache; whichever is missing is made again from the files (and kept)."""
    import oops

    osu_bytes = Path(item["map"]).read_bytes()
    kept = load_judged(cache, item["id"])
    if kept is None:
        osr_bytes = Path(item["replay"]).read_bytes()
        key = oops.replay_key(osr_bytes, osu_bytes)
        if key is None:
            return None, "no_map_key"
        entry, _ = map_entry(cache, osu_bytes, key[1], key[2])
        if not entry.get("scored"):
            return None, "map_not_scored"
        got = oops.score_play(osr_bytes, osu_bytes, rel, map_entry=entry, notes=True)
        if not save_judged(cache, item["id"], got):
            return None, "not_judged"
        kept = load_judged(cache, item["id"])
        if kept is None:
            return None, "not_judged"
    else:
        entry, _ = map_entry(cache, osu_bytes, kept["map_key"][1], kept["map_key"][2])
        if not entry.get("scored"):
            return None, "map_not_scored"
    n = kept["notes"]
    rows = [dict(zip(JUDGED_FIELDS, r)) for r in zip(*[n[k] for k in JUDGED_FIELDS])]
    return {"map_entry": entry, "judged": {"notes": rows}, "played_ts": item.get("played_ts")}, None


def prediction_sizes():
    """PREDICTION as the app is told it. OOPS_PREDICTION_TEST is for the tests only: "2,2,1" switches the work
    on with remake_after, block and min_earlier set to these, so a handful of test plays can be walked."""
    sizes = dict(PREDICTION)
    test = os.environ.get("OOPS_PREDICTION_TEST")
    if test:
        sizes.update(zip(("remake_after", "block", "min_earlier"), map(int, test.split(","))), on=True)
    return sizes


def own_numbers(data, cache):
    """A player's own numbers and shape. data: {"plays": [{"id", "replay", "map", "played_ts"}] NEWEST FIRST,
    "shape": true|false}. They are made from the latest PREDICTION["own_plays"] complete plays among those
    given (the model session's number; a play that stopped early says nothing about the notes not reached
    and is passed over). Reading stops there, so no more than that many plays are ever held in memory.
    "plays_read" says how many were used; with fewer than "min_earlier" of them there are no own numbers."""
    import oops

    rel = release()
    sizes = prediction_sizes()
    given = data.get("plays") or []
    plays, skipped, stopped_early = [], [], 0
    for item in given:
        if len(plays) >= sizes["own_plays"]:
            break
        try:
            play, why = prediction_play(item, cache, rel)
        except Exception as e:  # noqa: BLE001 - one bad play must not stop the rest
            play, why = None, f"{type(e).__name__}: {e}"[:200]
        if play is None:
            skipped.append({"id": item.get("id"), "reason": why})
        elif all(row["reached"] for row in play["judged"]["notes"]):
            plays.append(play)
        else:
            stopped_early += 1
    out = {"stamp": stamp(), "plays_given": len(given), "plays_read": len(plays), "stopped_early": stopped_early, "skipped": skipped, "own": None, "shape": None}
    if len(plays) < max(1, sizes["min_earlier"]):
        out["reason"] = "too_few_complete_plays"
        return out
    out["own"] = oops.own_numbers(plays, rel)
    if data.get("shape"):
        out["shape"] = oops.player_shape(plays, rel)
    return out


def predict_plays(data, cache):
    """What was predicted and what was played, for plays already made (a block of the history, or the plays a
    sync brought). data: {"own": <own numbers made ONLY from plays before these>, "plays": [{"id", "replay",
    "map"}]}. Per play: "predicted" (the core's whole answer, WITHOUT the attempts part: played less predicted
    is read against that one, model session 2026-12-17) and "played" (the same quantities as played).
    With no "own" (the player's oldest plays, which have too few plays before them) "predicted" is null and
    only "played" is given: whether the play was complete is what the attempts part needs of it.
    Seeing that the own numbers are from earlier plays is the caller's: nothing here can check it."""
    import oops

    rel = release()
    results = []
    for item in data.get("plays") or []:
        try:
            play, why = prediction_play(item, cache, rel)
            if play is None:
                results.append({"id": item.get("id"), "reason": why})
                continue
            results.append({"id": item["id"], "map_key": play["map_entry"].get("key"),
                            "predicted": oops.predict(play["map_entry"], data["own"], rel) if data.get("own") else None,
                            "played": oops.played_result(play["map_entry"], play["judged"], rel)})
        except Exception as e:  # noqa: BLE001
            results.append({"id": item.get("id"), "error": f"{type(e).__name__}: {e}"[:300]})
    return {"stamp": stamp(), "results": results}


def prediction_pp(osu_bytes, mods_text, sides):
    """The pp of the score the model expects (iyc 2026-12-17 15:31: "option 1 for now"): osu!'s published
    formula (core/lazerpp, the app's own) run once on each side's expected counts, as they are, not rounded.
    The model session stands behind that (round 16) and gave the reading for the screen: it sits a little
    high against the true mean pp, because a bad play loses more pp than a good one gains.
      - the 300s are the rest of the map's hit objects (spinners count as hit; the model has no say on them)
      - slider ends dropped and slider ticks missed go in as what they are. The core's ticks and the formula's
        "large ticks" count the same things, a slider's ticks and repeats (checked in tests/test_model.py)
      - the highest combo is the map's own, so the formula adds no hidden breaks beyond the counts given
      - accuracy from the note results, as the pp trainer's full-combo pp takes it
    Returns one pp per side, None where it can't be worked out (a mod the formula here does not cover)."""
    import lazerpp

    mods = {mods_text[i:i + 2]: {} for i in range(0, len(mods_text), 2)}
    attrs, playable = lazerpp.map_attributes(osu_bytes.decode("utf-8-sig", errors="replace"), mods)
    n = int(attrs["hit_circle_count"]) + int(attrs["slider_count"]) + int(attrs["spinner_count"])
    out = []
    for side in sides:
        miss, ok, meh = (max(0.0, float(side[k])) for k in ("misses", "n100", "n50"))
        great = max(0.0, n - miss - ok - meh)
        score = dict(accuracy=(300 * great + 100 * ok + 50 * meh) / (300 * n) if n else 1.0, max_combo=int(attrs["max_combo"]), great=great, ok=ok, meh=meh, miss=miss,
                     slider_tail_hit=max(0.0, attrs["slider_count"] - float(side.get("tails_dropped") or 0.0)), large_tick_miss=max(0.0, float(side.get("ticks_missed") or 0.0)), mods=mods, classic=False)
        got = lazerpp.score_pp(attrs, playable, score)
        out.append(round(got["pp"], 2) if got is not None and math.isfinite(got["pp"]) else None)
    return out


def predict_maps(data, cache):
    """Predictions on demand for maps, played or not (iyc 2026-12-17: "on demand"). data: {"own", "by_skill":
    bool, "next_attempts": 3, "maps": [{"id", "map": <file>, "mods": "" or "HDDT", "earlier_attempts": null or
    [{"accuracy", "misses", "ur"} of played less predicted], or "attempts": the player's plays of that map
    under any mods, each {"map_key", "predicted", "played"} as stored, from which earlier_attempts() takes
    the ones of this map and mods}]}. Earlier attempts are given only when EVERY
    earlier complete play of that map and mods has its played less predicted stored (model session
    2026-12-17); otherwise null, and the answer has no next_attempts. Map entries are kept in the cache: the
    first prediction of a map costs its scoring (about half a second), later ones almost nothing."""
    import oops

    rel = release()
    results = []
    for item in data.get("maps") or []:
        try:
            osu_bytes = Path(item["map"]).read_bytes()
            entry, _ = map_entry(cache, osu_bytes, item.get("mods") or "", item.get("settings") or "")
            if not entry.get("scored"):
                results.append({"id": item.get("id"), "reason": "map_not_scored", "reasons": entry.get("reasons")})
                continue
            earlier = item.get("earlier_attempts")
            if earlier is None and item.get("attempts") is not None:
                earlier = earlier_attempts([a for a in item["attempts"] if list(a.get("map_key") or []) == list(entry["key"])])
            prediction = oops.predict(entry, data["own"], rel, earlier_attempts=earlier, next_attempts=int(data.get("next_attempts") or 3), by_skill=bool(data.get("by_skill")))
            sides = [prediction["expected_at_these_levels"], prediction["predicted_for_this_player"]]
            try:  # pp is an extra: a map it can't be worked out for keeps its prediction
                both = [None, None] if item.get("settings") else prediction_pp(osu_bytes, item.get("mods") or "", sides)
            except Exception:  # noqa: BLE001
                both = [None, None]
            for side, pp in zip(sides, both):
                side["pp"] = pp
            results.append({"id": item["id"], "prediction": prediction})
        except Exception as e:  # noqa: BLE001
            results.append({"id": item.get("id"), "error": f"{type(e).__name__}: {e}"[:300]})
    return {"stamp": stamp(), "results": results}


def played_less_predicted(played, predicted):
    """What the core's attempts part takes of an earlier attempt: played less predicted_for_this_player, for
    accuracy, misses and unstable rate (FIELDS.md, predict). `predicted` is the stored answer of predict made
    without the attempts part. A play with no unstable rate (under two hits) passes None there, which the core
    counts and leaves out of the average (core 1.0.25)."""
    was = predicted["predicted_for_this_player"]
    return {k: None if played.get(k) is None else float(played[k]) - float(was[k]) for k in ("accuracy", "misses", "ur")}


def earlier_attempts(attempts):
    """The earlier attempts at one map and mods as the core's attempts part takes them, or None while they
    can't be given. attempts: the player's earlier plays of that map and mods that have values, each
    {"predicted": the stored prediction or null, "played": the stored played result or null}.
      - An attempt is a complete play (iyc 2026-12-17): one that stopped early is passed over.
      - A complete play with no prediction (one of the player's oldest plays) is passed as None: since core
        1.0.25 it is counted as an earlier attempt and left out of the map's own offset.
      - A play the background work has not reached yet has no played result, so nobody knows whether it was
        complete: then the count can't be right, and the answer is None (no next attempts shown) until it has."""
    if any(not a.get("played") for a in attempts):
        return None
    return [played_less_predicted(a["played"], a["predicted"]) if a.get("predicted") else None for a in attempts if a["played"].get("complete")]


def own_learning(data):
    """How much a repeat of a map is worth to this player against the average: a description for a player's
    page. data: {"plays": the player's stored predictions, oldest first, each {"map_key", "predicted",
    "played"}} (or "history": [{"earlier_attempts": <how many, a number: not the list predict takes>,
    "accuracy", "misses", "ur"}], played less predicted, ready made). Right only when the whole history has been walked (model session 2026-12-17): the caller asks
    for it then, not before."""
    import oops

    history = list(data.get("history") or [])
    seen = {}
    for play in data.get("plays") or []:  # oldest first
        before = seen.setdefault(json.dumps(play.get("map_key")), [])
        earlier = earlier_attempts(before)
        if earlier is not None and play.get("predicted") and (play.get("played") or {}).get("complete"):
            less = played_less_predicted(play["played"], play["predicted"])
            if all(v is not None for v in less.values()):  # own_learning takes whole rows only
                history.append({"earlier_attempts": len(earlier), **less})
        before.append(play)
    return {"stamp": stamp(), "learning": oops.own_learning(history, release())}


def score_maps(items):
    """Score maps the player may not have played, for the trainer. items: [{"id", "map", "mods"}] with mods as
    text ("" or "HDDT"). Nothing is put in the cache: only the small summary is kept, by the app."""
    import oops

    rel = release()
    out = []
    for item in items:
        try:
            entry = oops.score_map(Path(item["map"]).read_bytes(), item.get("mods") or "", "", rel)
            out.append({"id": item["id"], "summary": trainer_summary(entry)})
        except Exception as e:  # noqa: BLE001 - one bad map must not stop the rest
            out.append({"id": item.get("id"), "summary": {"scored": False, "reasons": ["unreadable"], "error": f"{type(e).__name__}: {e}"[:200]}})
    return {"stamp": stamp(), "results": out}


def estimate_maps(data):
    """What the player can expect from each map: the core's estimate at the player's levels.
    data: {"items": [{"id", "map", "mods"}], "levels": {board id: points}}."""
    import oops

    rel = release()
    out = []
    for item in data.get("items") or []:
        try:
            entry = oops.score_map(Path(item["map"]).read_bytes(), item.get("mods") or "", "", rel)
            got = oops.estimate(entry, data.get("levels") or {}, rel)
            out.append({"id": item["id"], "scored": bool(got.get("scored")), "boards": got.get("boards") or {}, "map": entry.get("map")})
        except Exception as e:  # noqa: BLE001
            out.append({"id": item.get("id"), "scored": False, "boards": {}, "error": f"{type(e).__name__}: {e}"[:200]})
    return {"stamp": stamp(), "results": out}


def pp_maps(data):
    """The pp trainer: pp of a full combo at one accuracy on maps the player may not have played, by osu!'s
    published formula. data: {"items": [{"id", "map", "mods"}], "accuracy": 0..1}; mods as text ("" or "HDDT").
    The misses are none and every lost mark is a 100, which is how a full combo usually loses accuracy."""
    import lazerpp

    accuracy = min(1.0, max(0.0, float(data.get("accuracy") or 1.0)))
    results = []
    for item in data.get("items") or []:
        out = {"id": item.get("id"), "pp": None}
        try:
            text = item.get("mods") or ""
            mods = {text[i:i + 2]: {} for i in range(0, len(text), 2)}
            attrs, playable = lazerpp.map_attributes(Path(item["map"]).read_bytes().decode("utf-8-sig", errors="replace"), mods)
            n = int(attrs["hit_circle_count"]) + int(attrs["slider_count"]) + int(attrs["spinner_count"])
            ok = min(n, int(round(n * (1.0 - accuracy) * 1.5)))  # a 100 costs two thirds of a note's marks
            score = dict(accuracy=(300 * (n - ok) + 100 * ok) / (300 * n) if n else 1.0, max_combo=int(attrs["max_combo"]), great=n - ok, ok=ok, meh=0, miss=0,
                         slider_tail_hit=int(attrs["slider_count"]), large_tick_miss=0, mods=mods, classic=False)
            got = lazerpp.score_pp(attrs, playable, score)
            if got is not None and math.isfinite(got["pp"]):
                out["pp"] = round(got["pp"], 2)
                out["stars"] = round(attrs["star_rating"], 2)
        except Exception as e:  # noqa: BLE001 - one bad map must not stop the rest
            out["error"] = f"{type(e).__name__}: {e}"[:200]
        results.append(out)
    return {"lazer_version": lazerpp.LAZER_VERSION, "accuracy": accuracy, "results": results}


def export_plays(data):
    """Bundle the player's plays for the model's fit into one zip. Which plays are wanted is the model's decision:
    the core's own `export_wanted(header, facts, release)` when it has that call (-> {"wanted": bool, "map": bool});
    until then, the plays the core's `levels` counts (those it left out carry a reason in "left_out").

    data: {"player_id", "plays": [{"id", "header", "facts", "left_out": [reasons] or null, "replay": file or null,
    "map": file or null, "map_hash"}], "out_folder", "dry": bool, "app_version"}. Plays already sent are not passed in.
    The zip is named from the date and the player's id number. With "dry" nothing is written: only the counts."""
    import datetime
    import zipfile

    import oops

    rel = release()
    rule = getattr(oops, "export_wanted", None)
    rule_version = None
    chosen, missing = [], 0
    for p in data.get("plays") or []:
        if rule is not None:
            got = rule(p.get("header") or {}, p.get("facts") or {}, rel)
            wanted, with_map = bool(got.get("wanted")), bool(got.get("map", True))
            rule_version = got.get("rule_version", rule_version)
        else:
            wanted, with_map = p.get("left_out") is not None and not p["left_out"], True
        if not wanted:
            continue
        if not p.get("replay") or (with_map and not p.get("map")):
            missing += 1  # a wanted play whose replay or map file is no longer on this PC
            continue
        chosen.append((p, with_map))
    out = {"rule": "core" if rule is not None else "counted_by_levels", "plays": len(chosen), "maps": len({p["map_hash"] for p, m in chosen if m}), "files_gone": missing, "file": None, "sent": []}
    if data.get("dry") or not chosen:
        return out
    today = datetime.date.today().isoformat()
    folder = Path(data["out_folder"])
    folder.mkdir(parents=True, exist_ok=True)
    name, n = f"oops-{data['player_id']}-{today}.zip", 1
    while (folder / name).exists():  # a second export on one day gets -2, -3 ...
        n += 1
        name = f"oops-{data['player_id']}-{today}-{n}.zip"
    part = folder / (name + ".part")
    def line(p, with_map):
        # what lets the fit find the map (by its md5) and check that its own run of the same core agrees with the sender's
        h = p.get("header") or {}
        return {"replay": p["id"], "map": p.get("map_hash") if with_map else None, "facts": p.get("facts") or {},
                **{k: h.get(k) for k in ("map_md5", "key_mods", "key_settings", "played_at_unix", "judged_300", "judged_100", "judged_50", "judged_miss")},
                "general_value": p.get("general_value")}

    manifest = {"player_id": data["player_id"], "made": today, "app_version": data.get("app_version"), "stamp": stamp(), "rule": out["rule"], "rule_version": rule_version,
                "made_by": "the oO!ps app, when the player pressed Make the file in Settings",
                "plays": [line(p, m) for p, m in chosen]}
    maps = set()
    with zipfile.ZipFile(part, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("manifest.json", json.dumps(manifest, indent=1))
        for p, with_map in chosen:
            z.write(p["replay"], f"replays/{p['id']}.osr")
            if with_map and p["map_hash"] not in maps:
                maps.add(p["map_hash"])
                z.write(p["map"], f"maps/{p['map_hash']}.osu")
    part.replace(folder / name)
    out.update(file=str(folder / name), bytes=(folder / name).stat().st_size, sent=[p["id"] for p, _ in chosen])
    return out


def strain_many(items):
    """The demand of each play on the tapping and aiming hand, second by second (core/strain.py). items: [{"id", "replay", "map"}]."""
    import strain

    rel = release()
    out = []
    for item in items:
        try:
            out.append({"id": item["id"], "load": strain.play_load(Path(item["replay"]).read_bytes(), Path(item["map"]).read_bytes(), rel)})
        except Exception as e:  # noqa: BLE001 - one bad play must not stop the rest
            out.append({"id": item.get("id"), "load": {"ok": False, "why": f"{type(e).__name__}: {e}"[:160]}})
    return {"version": strain.VERSION, "results": out}


def _mods_list(mods):
    """lazer's stored mods as the list form the core takes: ["HD", {"acronym": "DT", "settings": {...}}]."""
    if isinstance(mods, str):
        mods = json.loads(mods or "[]")
    out = []
    for m in mods or []:
        if isinstance(m, str):
            out.append(m)
        elif isinstance(m, dict) and m.get("acronym"):
            out.append({"acronym": m["acronym"], "settings": m.get("settings") or {}} if m.get("settings") else m["acronym"])
    return out


def levels_now(data, cache):
    """The display level per board from stored plays. data: {"plays": [{"header", "map_key", "boards"}, ...],
    "facts": {replay sha256: {"map_status", "signed_in"}}, "as_of": seconds or null}."""
    import oops

    # Each map's table is copied once into one file beside the map entries, so that working the levels out
    # again (after every new play) does not open every map's own file: only maps not in it yet are opened.
    # Two tables per map: "e", what levels needs of it, and "t", its expected unstable rate by level (core 1.0.17),
    # from which levels says how each play's timing compared with what the model expected of it.
    kept = load_tables(cache)
    known = len(kept)
    tables, timing = {}, {}
    for p in data["plays"]:
        key = p.get("map_key")
        if not key or tuple(key) in tables:
            continue
        name = json.dumps(list(key), separators=(",", ":"))
        if name not in kept:
            entry = load_entry(cache, key)
            if entry is None or not entry.get("scored"):
                continue
            kept[name] = {"e": entry["expected"], "t": entry.get("expected_unstable_rate")}
        tables[tuple(key)] = kept[name]["e"]
        if kept[name].get("t") is not None:
            timing[tuple(key)] = kept[name]["t"]
    if len(kept) > known:
        save_tables(cache, kept)
    rel = release()
    # Maps that are not ranked or approved (Settings; iyc 2026-12-07): the statuses the player asked to count as
    # well. Only names the release allows are passed on; which plays then count is the core's doing.
    allowed = list(rel["boards"].get("addable_map_statuses") or [])
    also = [s for s in allowed if s in set(data.get("also_statuses") or [])]
    more = {"also_statuses": also} if also else {}
    out = oops.levels(data["plays"], tables, rel, facts=data.get("facts") or None, as_of=data.get("as_of"), timing_tables=timing, **more)
    return {"stamp": stamp(), "board_list": [{"id": b["id"], "name": b["name"]} for b in rel["boards"]["boards"] if b.get("shown", True)],
            "min_plays": rel["boards"].get("display_level_min_plays", 20), "also_statuses": also, "addable_map_statuses": allowed, **out}


def trends(data):
    """Trend figures for series of points over time (the Timing page's tiles). data: {"series": {id: {"points":
    [[unix seconds, value], ...], "reference_time": seconds or null, "lower_is_better": true | false}}}.
    Every figure and every rule (how many points a figure needs, what "best" is) is the core's (oops.trend)."""
    import oops

    rel = release()
    out = {}
    for name, s in (data.get("series") or {}).items():
        points = [(float(t), float(v)) for t, v in (s.get("points") or []) if t is not None and v is not None]
        out[name] = oops.trend(points, rel, reference_time=s.get("reference_time"), lower_is_better=bool(s.get("lower_is_better", True)))
    return {"series": out}


def skill_stats(data):
    """The numbers for the skill pages' graphs, from stored stats blocks. data: {"blocks": {replay: block},
    "groups": [{"id", "plays": [replay, ...]}], "levels": {group id: {board id: points}} or null}.
    Each block is sent once however many groups it is in. Every definition is the core's (oops.skill_stats)."""
    import oops

    blocks = data.get("blocks") or {}
    groups = [{"id": g["id"], "plays": [blocks[r] for r in g.get("plays") or [] if blocks.get(r)]} for g in data.get("groups") or []]
    return oops.skill_stats(groups, release(), levels=data.get("levels") or None)


def reference_check(reference, maps):
    """Run the release's reference plays through the three calls and compare with the stored outputs."""
    import contextlib
    import io
    import shutil
    import tempfile

    import check_reference

    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp) / PINNED_RELEASE
        shutil.copytree(release_folder(), folder)
        shutil.copytree(reference, folder / "reference")
        log = io.StringIO()
        with contextlib.redirect_stdout(log):
            passed = check_reference.run(str(folder), str(maps))
    return {"passed": bool(passed), "log": log.getvalue().strip().splitlines(), "stamp": stamp()}


def clean(value):
    """JSON has no NaN or infinity; turn them into null."""
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {str(k): clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean(v) for v in value]
    return value


def numpy_check():
    """The numpy version, after a small sum that proves it really works here; None if it isn't there.

    Judging needs only the standard library. The model's scoring needs numpy,
    so the packed program carries it and says here whether it runs.
    """
    try:
        import numpy

        a = numpy.arange(12, dtype=numpy.float64).reshape(3, 4)
        if abs(float((a @ a.T).sum()) - 1134.0) > 1e-9 or abs(float(numpy.exp(numpy.log(a + 1)).sum()) - 78.0) > 1e-9:
            return "broken"
        return numpy.__version__
    except Exception:  # noqa: BLE001 - missing or unusable; the caller reports it
        return None


def lazer_mods(mods):
    """lazer's stored mods ([{"acronym": "DT", "settings": {...}}], or that as text) as {acronym: settings}."""
    if isinstance(mods, str):
        mods = json.loads(mods or "[]")
    if isinstance(mods, dict):
        return mods
    return {m["acronym"]: (m.get("settings") or {}) for m in (mods or []) if isinstance(m, dict) and m.get("acronym")}


def pp_many(items):
    """pp for each play, by osu!'s published formula (core/lazerpp). A map is worked out once per mod combination.

    Each answer is {"id", "pp"} or {"id", "pp": None, "why": a short code}:
    mod (a mod the translation doesn't cover), map (the beatmap couldn't be read), score (the score's numbers are unusable).
    """
    import lazerpp

    cache = {}
    results = []
    for item in items:
        out = {"id": item.get("id"), "pp": None}
        try:
            mods = lazer_mods(item.get("mods"))
            stats = item.get("statistics") or {}
            if isinstance(stats, str):
                stats = json.loads(stats or "{}")
            # only the mods that change the map decide which calculation can be shared
            key = (item["map"], json.dumps({k: v for k, v in sorted(mods.items()) if k in ("EZ", "HR", "HD", "DT", "NC", "HT", "DC", "DA", "FL")}, sort_keys=True))
            if key not in cache:
                try:
                    text = Path(item["map"]).read_bytes().decode("utf-8-sig", errors="replace")
                    cache[key] = lazerpp.map_attributes(text, mods)
                except Exception as e:  # noqa: BLE001
                    cache[key] = e
            if isinstance(cache[key], Exception):
                out["why"] = "map"
            else:
                attrs, playable = cache[key]
                score = dict(accuracy=float(item["accuracy"]), max_combo=int(item["max_combo"]),
                             great=int(stats.get("great", 0)), ok=int(stats.get("ok", 0)), meh=int(stats.get("meh", 0)), miss=int(stats.get("miss", 0)),
                             slider_tail_hit=int(stats.get("slider_tail_hit", 0)), large_tick_miss=int(stats.get("large_tick_miss", 0)),
                             mods=mods, classic="CL" in mods and mods["CL"].get("no_slider_head_accuracy", True) is not False)
                got = lazerpp.score_pp(attrs, playable, score)
                if got is None:
                    out["why"] = "mod"
                elif not math.isfinite(got["pp"]):
                    out["why"] = "score"
                else:
                    out["pp"] = round(got["pp"], 3)
                    out["stars"] = round(attrs["star_rating"], 3)
        except Exception:  # noqa: BLE001 - one bad play must not stop the rest
            out["why"] = "score"
        results.append(out)
    return {"lazer_version": lazerpp.LAZER_VERSION, "results": results}


def run(argv):
    parser = argparse.ArgumentParser(prog="oops-core")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("version")
    j = sub.add_parser("judge")
    j.add_argument("--replay", required=True)
    j.add_argument("--map", required=True)
    j.add_argument("--notes", action="store_true", help="include the per-note records")
    m = sub.add_parser("judge-many", help="judge several plays in one go; headers only")
    m.add_argument("--list", required=True, help='a JSON file: [{"id": ..., "replay": <file>, "map": <file>}, ...]')
    i = sub.add_parser("inspect", help="everything the Play inspector shows for one play")
    i.add_argument("--replay", help="left out: the map alone, under --mods")
    i.add_argument("--mods", default="", help='with no replay: the mods as text, "" or "HDDT"')
    i.add_argument("--map", required=True)
    pp = sub.add_parser("pp-many", help="pp for several plays in one go, by osu!'s published formula")
    pp.add_argument("--list", required=True, help='a JSON file: [{"id", "map": <file>, "mods": [...], "accuracy", "max_combo", "statistics": {...}}, ...]')
    sm = sub.add_parser("score-many", help="judge and value several plays; map entries are kept in the cache folder")
    sm.add_argument("--list", required=True, help='a JSON file: [{"id", "replay": <file>, "map": <file>, "mods": lazer\'s mods}, ...]')
    sm.add_argument("--cache", required=True)
    for name, text, cached in (("own-numbers", "the prediction call: a player's own numbers (and shape) from the plays given", True),
                               ("predict-plays", "the prediction call: predicted and played for plays already made", True),
                               ("predict-maps", "the prediction call: predictions on demand for maps", True),
                               ("own-learning", "the prediction call: what a repeat of a map is worth to this player", False)):
        pc = sub.add_parser(name, help=text)
        pc.add_argument("--request", required=True, help="a JSON file; see the function of the same name in cli.py")
        if cached:
            pc.add_argument("--cache", required=True)
    lv = sub.add_parser("levels", help="the display level per board from stored plays")
    lv.add_argument("--plays", required=True, help='a JSON file: {"plays": [...], "facts": {...}, "as_of": null}')
    lv.add_argument("--cache", required=True)
    mp = sub.add_parser("map", help="one map under one mod combination, with every per-note field (for Map analysis)")
    mp.add_argument("--map", required=True)
    mp.add_argument("--mods", default="[]")
    mp.add_argument("--replay", help="take the mods from this replay instead of --mods")
    mp.add_argument("--cache", required=True)
    mp.add_argument("--levels", help='answer with the timing the model expects at these levels instead of the entry: a number of points, or {"<board id>": points}')
    tr = sub.add_parser("trend", help="trend figures for series of points over time")
    tr.add_argument("--input", required=True, help="a JSON file: {series: {id: {points, reference_time, lower_is_better}}}")
    ss = sub.add_parser("skill-stats", help="the numbers for the skill pages' graphs, from stored stats blocks")
    ss.add_argument("--input", required=True, help='a JSON file: {"blocks": {...}, "groups": [...], "levels": {...}}')
    sm = sub.add_parser("score-maps", help="the trainer: each map's level on the boards, for maps not played")
    sm.add_argument("--list", required=True, help="a JSON file: [{id, map, mods}]")
    em = sub.add_parser("estimate-maps", help="the trainer: what the player can expect from each map")
    em.add_argument("--input", required=True, help="a JSON file: {items: [{id, map, mods}], levels: {board: points}}")
    pm = sub.add_parser("pp-maps", help="the pp trainer: pp of a full combo at one accuracy on each map")
    pm.add_argument("--input", required=True, help="a JSON file: {items: [{id, map, mods}], accuracy}")
    ex = sub.add_parser("export", help="bundle the plays the model's fit wants into one zip")
    ex.add_argument("--input", required=True, help="a JSON file: see export_plays")
    tr = sub.add_parser("trace", help="the cursor's speed, acceleration and jerk at every frame of one play (made on demand, never stored)")
    tr.add_argument("--replay", required=True)
    tr.add_argument("--map", required=True)
    st = sub.add_parser("strain-many", help="each play's demand on the tapping and aiming hand, second by second")
    st.add_argument("--list", required=True, help="a JSON file: [{id, replay, map}]")
    sub.add_parser("strain-version", help="the version of the strain measure")
    rc = sub.add_parser("reference-check", help="prove this copy of the core gives the release's numbers")
    rc.add_argument("--reference", required=True, help="the folder holding reference.json, the replays and the expected outputs")
    rc.add_argument("--maps", required=True, help="a folder holding the reference maps' .osu files, searched by md5")
    args = parser.parse_args(argv)

    import judge

    if args.command == "version":
        import lazerpp

        out = {"ok": True, "cli_version": CLI_VERSION, "format_version": judge.FORMAT_VERSION, "python": sys.version.split()[0], "numpy": numpy_check(),
               "pp_lazer_version": lazerpp.LAZER_VERSION}
        try:
            out["trainer"] = release()["boards"].get("trainer")  # the trainer's zone is the release's (boards.json)
        except Exception:  # noqa: BLE001 - the stamp error below says why
            out["trainer"] = None
        try:  # the release's words for lazer's map status numbers, so the app can tell which library maps count
            b = release()["boards"]
            out["map_statuses"] = {"names": b.get("map_status_names") or {}, "counting": b.get("counting_map_statuses") or ["ranked", "approved"],
                                   "addable": b.get("addable_map_statuses") or []}
            # the release's rule for how alike two maps are (round 13), as it is: the app applies it as written
            out["map_alike"] = b.get("map_alike")
            out["prediction"] = prediction_sizes()
            out["shape_range"] = shape_range(release_folder().name, b)
        except Exception:  # noqa: BLE001
            out["map_statuses"] = None
            out["map_alike"] = None
        try:
            out.update(stamp=stamp(), stamp_text=stamp_text())
        except Exception as e:  # noqa: BLE001 - the app says the model can't run, and judging still works
            out.update(stamp=None, stamp_error=f"{type(e).__name__}: {e}"[:300])
        built = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent)) / "reference-check.json"
        try:
            out["reference_check"] = json.loads(built.read_text(encoding="utf-8"))  # written by the build when the check ran there
        except Exception:  # noqa: BLE001
            out["reference_check"] = None
        return out

    if args.command == "score-many":
        return {"ok": True, **score_many(json.loads(Path(args.list).read_text(encoding="utf-8")), args.cache)}

    if args.command in ("own-numbers", "predict-plays", "predict-maps", "own-learning"):
        data = json.loads(Path(args.request).read_text(encoding="utf-8"))
        if args.command == "own-learning":
            return {"ok": True, **own_learning(data)}
        return {"ok": True, **{"own-numbers": own_numbers, "predict-plays": predict_plays, "predict-maps": predict_maps}[args.command](data, args.cache)}

    if args.command == "levels":
        out = {"ok": True, **levels_now(json.loads(Path(args.plays).read_text(encoding="utf-8")), args.cache)}
        # levels are worked out after every sync, so this is where the folders an older model left behind go
        out["old_caches_removed"] = forget_old_caches(args.cache)
        return out

    if args.command == "map":
        import oops

        osu_bytes = Path(args.map).read_bytes()
        rel = release()
        if args.replay:
            key = oops.replay_key(Path(args.replay).read_bytes(), osu_bytes)
            if key is None:
                raise ValueError("the replay could not be read")
            entry = oops.score_map(osu_bytes, key[1], key[2], rel, notes="all")
        else:
            # the mods as lazer's list, or as plain text ("HDDT") when they come from the trainer
            mods = _mods_list(args.mods) if args.mods.strip().startswith("[") else args.mods.strip()
            entry = oops.score_map(osu_bytes, mods, "", rel, notes="all")
        if args.levels:
            # the timing the model expects on each note at these levels (the core's own call; the screens only draw it)
            levels = json.loads(args.levels)
            if isinstance(levels, dict):
                levels = {str(k): float(v) for k, v in levels.items() if isinstance(v, (int, float)) and not isinstance(v, bool)}
            elif isinstance(levels, (int, float)) and not isinstance(levels, bool):
                levels = float(levels)
            else:
                raise ValueError("the levels must be a number of points or one per board")
            out = {"ok": True, "stamp": stamp(), "timing": oops.expected_timing(entry, levels, rel)}
            if hasattr(oops, "expected_by_skill"):
                # what each skill board expects to count on every note, for misses and for timing (core 1.0.22,
                # round 14). Finished numbers from the core: the app and the screens add, multiply and sum nothing.
                # With a replay the play is judged too (a tenth of a second), for the row "earlier misses, this play".
                play = oops.score_play(Path(args.replay).read_bytes(), osu_bytes, rel, map_entry=entry, notes=True) if args.replay else None
                out["by_skill"] = oops.expected_by_skill(entry, levels, rel, play=play)
            return out
        boards = rel["boards"]
        # what the screens need to turn the entry's levels into points and chances; all of it from the release
        return {"ok": True, "stamp": stamp(), "entry": entry, "points": boards["points"], "kinds": list(rel["rulers"]["kinds"]),
                "kinds_of_board": {b["id"]: boards["kinds_of_board"].get(b["name"], []) for b in boards["boards"]},
                "board_list": [{"id": b["id"], "name": b["name"]} for b in boards["boards"] if b.get("shown", True)]}

    if args.command == "trend":
        return {"ok": True, **trends(json.loads(Path(args.input).read_text(encoding="utf-8")))}
    if args.command == "skill-stats":
        return {"ok": True, **skill_stats(json.loads(Path(args.input).read_text(encoding="utf-8")))}

    if args.command == "score-maps":
        return {"ok": True, **score_maps(json.loads(Path(args.list).read_text(encoding="utf-8")))}
    if args.command == "estimate-maps":
        return {"ok": True, **estimate_maps(json.loads(Path(args.input).read_text(encoding="utf-8")))}
    if args.command == "pp-maps":
        return {"ok": True, **pp_maps(json.loads(Path(args.input).read_text(encoding="utf-8")))}
    if args.command == "export":
        return {"ok": True, **export_plays(json.loads(Path(args.input).read_text(encoding="utf-8")))}
    if args.command == "trace":
        import oops

        got = oops.cursor_trace(Path(args.replay).read_bytes(), Path(args.map).read_bytes(), release())
        # the positions are left out: the Play inspector already holds the cursor's track
        return {"ok": True, **{k: got.get(k) for k in ("traced", "error", "frames", "rate", "t_real_ms", "speed_px", "accel_px", "jerk_px")}}
    if args.command == "strain-many":
        return {"ok": True, **strain_many(json.loads(Path(args.list).read_text(encoding="utf-8")))}
    if args.command == "strain-version":
        import strain

        return {"ok": True, "version": strain.VERSION}
    if args.command == "reference-check":
        return {"ok": True, **reference_check(args.reference, args.maps)}

    if args.command == "pp-many":
        return {"ok": True, **pp_many(json.loads(Path(args.list).read_text(encoding="utf-8")))}

    if args.command == "judge-many":
        results = []
        for item in json.loads(Path(args.list).read_text(encoding="utf-8")):
            try:
                r = judge.judge_play(Path(item["replay"]).read_bytes(), Path(item["map"]).read_bytes(), release()["mods"])
                results.append({"id": item["id"], "header": r["header"]})
            except Exception as e:  # noqa: BLE001 - one bad play must not stop the rest
                results.append({"id": item.get("id"), "error": f"{type(e).__name__}: {e}"[:300]})
        return {"ok": True, "format_version": judge.FORMAT_VERSION, "results": results}

    if args.command == "inspect":
        import inspect_play  # noqa: F401 - kept under its own name: `inspect` is a standard library module

        if not args.replay:
            return {"ok": True, "format_version": judge.FORMAT_VERSION, **inspect_play.inspect_map(Path(args.map).read_bytes(), args.mods)}
        return {"ok": True, "format_version": judge.FORMAT_VERSION, **inspect_play.inspect_play(Path(args.replay).read_bytes(), Path(args.map).read_bytes(), release()["mods"])}

    result = judge.judge_play(Path(args.replay).read_bytes(), Path(args.map).read_bytes(), release()["mods"])
    out = {"ok": True, "format_version": result["format_version"], "header": result["header"]}
    if args.notes:
        out["notes"] = result["notes"]
    return out


def main(argv=None):
    try:
        out, code = run(sys.argv[1:] if argv is None else argv), 0
    except SystemExit as e:  # argparse: bad arguments
        out, code = {"ok": False, "error": "bad arguments"}, int(e.code or 1) or 1
    except Exception as e:  # noqa: BLE001 - everything becomes one readable line
        out, code = {"ok": False, "error": f"{type(e).__name__}: {e}"[:300]}, 1
    sys.stdout.write(json.dumps(clean(out), ensure_ascii=True, allow_nan=False, separators=(",", ":")) + "\n")
    sys.stdout.flush()
    return code


if __name__ == "__main__":
    sys.exit(main())
