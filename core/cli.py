"""The oO!ps scoring core as a command the desktop app runs.

    oops-core version
    oops-core judge --replay <file> --map <file> [--notes]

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


def run(argv):
    parser = argparse.ArgumentParser(prog="oops-core")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("version")
    j = sub.add_parser("judge")
    j.add_argument("--replay", required=True)
    j.add_argument("--map", required=True)
    j.add_argument("--notes", action="store_true", help="include the per-note records")
    args = parser.parse_args(argv)

    import judge

    if args.command == "version":
        return {"ok": True, "cli_version": CLI_VERSION, "format_version": judge.FORMAT_VERSION, "python": sys.version.split()[0]}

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
