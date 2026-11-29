"""The scoring core's command, run the way the app runs it."""
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

CLI = Path(__file__).resolve().parent.parent / "core" / "cli.py"
DATA = os.environ.get("OOPS_TEST_DATA")


def call(*args):
    p = subprocess.run([sys.executable, str(CLI), *args], capture_output=True, text=True)
    lines = p.stdout.strip().splitlines()
    assert len(lines) == 1, p.stdout + p.stderr
    return p.returncode, json.loads(lines[0])


def test_version():
    code, out = call("version")
    assert code == 0 and out["ok"] and out["format_version"] >= 1


def test_a_missing_file_is_one_readable_error():
    code, out = call("judge", "--replay", "nope.osr", "--map", "nope.osu")
    assert code == 1 and out["ok"] is False and "nope.osr" in out["error"]


def test_bad_arguments_are_an_error_not_a_crash():
    code, out = call("frobnicate")
    assert code != 0 and out["ok"] is False


def test_rubbish_files_are_a_play_that_cannot_be_judged(tmp_path):
    (tmp_path / "a").write_bytes(b"\x00not a replay")
    (tmp_path / "b").write_bytes(b"not a map")
    code, out = call("judge", "--replay", str(tmp_path / "a"), "--map", str(tmp_path / "b"))
    assert code == 0 and out["ok"]
    assert out["header"]["judged"] is False and out["header"]["reasons"] == ["unreadable"]


@pytest.mark.skipif(not DATA, reason="OOPS_TEST_DATA is not set")
def test_real_plays_are_judged():
    data = Path(DATA)
    picks = [p for p in json.loads((data / "picks.json").read_text()) if (data / p["map_file"]).is_file()]
    assert len(picks) >= 5
    for p in picks:
        code, out = call("judge", "--replay", str(data / p["replay_file"]), "--map", str(data / p["map_file"]), "--notes")
        h = out["header"]
        assert code == 0 and h["judged"] is True, p["label"]
        assert h["replay_sha256"] == p["replay_hash"]
        assert h["map_md5_matches"] is True
        assert len(out["notes"]) == h["notes"] > 0
        # the judging agrees with the hit counts lazer saved in the replay
        # (lazer also counts spinners as 300s; they are not notes here, hence the small allowance)
        for k in ("300", "100", "50", "miss"):
            assert abs(h[f"judged_{k}"] - h[f"counts_{k}"]) <= max(2, h["notes"] // 200), (p["label"], k)
        assert 20 < h["unstable_rate"] < 400
