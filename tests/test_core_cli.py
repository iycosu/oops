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
    assert out["numpy"] not in (None, "broken")  # the model's scoring will need it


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


@pytest.mark.skipif(not DATA, reason="OOPS_TEST_DATA is not set")
def test_many_plays_in_one_go(tmp_path):
    data = Path(DATA)
    picks = [p for p in json.loads((data / "picks.json").read_text()) if (data / p["map_file"]).is_file()][:3]
    items = [{"id": p["replay_hash"], "replay": str(data / p["replay_file"]), "map": str(data / p["map_file"])} for p in picks]
    items.insert(1, {"id": "gone", "replay": str(tmp_path / "nope"), "map": str(tmp_path / "nope")})
    (tmp_path / "list.json").write_text(json.dumps(items), encoding="utf-8")
    code, out = call("judge-many", "--list", str(tmp_path / "list.json"))
    assert code == 0 and out["ok"]
    assert [r["id"] for r in out["results"]] == [i["id"] for i in items]
    assert "error" in out["results"][1] and "header" not in out["results"][1]  # one bad play doesn't stop the rest
    for r in out["results"][:1] + out["results"][2:]:
        assert r["header"]["judged"] is True and r["header"]["replay_sha256"] == r["id"]
        assert "notes" not in r


@pytest.mark.skipif(not DATA, reason="OOPS_TEST_DATA is not set")
def test_the_inspector_gets_the_cursor_the_keys_and_the_map():
    data = Path(DATA)
    for p in [p for p in json.loads((data / "picks.json").read_text()) if (data / p["map_file"]).is_file()][:4]:
        code, out = call("inspect", "--replay", str(data / p["replay_file"]), "--map", str(data / p["map_file"]))
        assert code == 0 and out["ok"], p["label"]
        rate, radius = out["map"]["rate"], out["map"]["radius_px"]
        objects = {o["i"]: o for o in out["objects"]}
        assert len(out["facts"]) == len(objects) >= len(out["notes"])
        assert all(o["path"][0] == [o["x"], o["y"]] or abs(o["path"][0][0] - o["x"]) < 0.2 for o in objects.values() if o["kind"] == "slider")
        # every hit note has a key press at its time plus its hit error, inside the circle
        presses = out["presses"]
        hit = [n for n in out["notes"] if n["hit_err_ms"] is not None]
        assert len(hit) > 100
        found = 0
        for n in hit:
            o = objects[n["note_idx"]]
            t = o["t"] + n["hit_err_ms"] * rate
            near = [q for q in presses if abs(q[0] - t) <= 3]
            if any(((q[1] - o["x"]) ** 2 + (q[2] - o["y"]) ** 2) ** 0.5 <= radius + 1 for q in near):
                found += 1
        assert found >= 0.98 * len(hit), (p["label"], found, len(hit))
        assert all(q[4] >= q[0] and q[3] in (1, 2) for q in presses)
