"""The oO!ps scoring core as a command the desktop app runs.

    oops-core version
    oops-core judge --replay <file> --map <file> [--notes]
    oops-core judge-many --list <file>
    oops-core inspect --replay <file> --map <file>
    oops-core pp-many --list <file>

It prints one line of JSON and exits. `{"ok": true, ...}` on success;
`{"ok": false, "error": "..."}` with exit code 1 when the command itself
could not run (a file missing, a bad argument). A play that can't be judged
is still a success: its header says `judged: false` and why.

The app ships this packed into a small program, so players never install
Python. Standard library only.
"""
import argparse
import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # so `judge` is found when run as a plain script

CLI_VERSION = 1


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
    i.add_argument("--replay", required=True)
    i.add_argument("--map", required=True)
    pp = sub.add_parser("pp-many", help="pp for several plays in one go, by osu!'s published formula")
    pp.add_argument("--list", required=True, help='a JSON file: [{"id", "map": <file>, "mods": [...], "accuracy", "max_combo", "statistics": {...}}, ...]')
    args = parser.parse_args(argv)

    import judge

    if args.command == "version":
        import lazerpp

        return {"ok": True, "cli_version": CLI_VERSION, "format_version": judge.FORMAT_VERSION, "python": sys.version.split()[0], "numpy": numpy_check(),
                "pp_lazer_version": lazerpp.LAZER_VERSION}

    if args.command == "pp-many":
        return {"ok": True, **pp_many(json.loads(Path(args.list).read_text(encoding="utf-8")))}

    if args.command == "judge-many":
        results = []
        for item in json.loads(Path(args.list).read_text(encoding="utf-8")):
            try:
                r = judge.judge_play(Path(item["replay"]).read_bytes(), Path(item["map"]).read_bytes())
                results.append({"id": item["id"], "header": r["header"]})
            except Exception as e:  # noqa: BLE001 - one bad play must not stop the rest
                results.append({"id": item.get("id"), "error": f"{type(e).__name__}: {e}"[:300]})
        return {"ok": True, "format_version": judge.FORMAT_VERSION, "results": results}

    if args.command == "inspect":
        import inspect_play  # noqa: F401 - kept under its own name: `inspect` is a standard library module

        return {"ok": True, "format_version": judge.FORMAT_VERSION, **inspect_play.inspect_play(Path(args.replay).read_bytes(), Path(args.map).read_bytes())}

    result = judge.judge_play(Path(args.replay).read_bytes(), Path(args.map).read_bytes())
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
