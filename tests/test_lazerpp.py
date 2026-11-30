"""The pp calculation (core/lazerpp), against osu!lazer's own numbers."""
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "core"))

import lazerpp  # noqa: E402
from lazerpp.path import BEZIER, LINEAR, PERFECT, SliderPath  # noqa: E402

DATA = os.environ.get("OOPS_TEST_DATA")
HAVE_PP = bool(DATA) and (Path(DATA) / "expected-pp.json").is_file()

SMALL_MAP = """osu file format v14

[General]
StackLeniency: 0.7
Mode: 0

[Difficulty]
HPDrainRate:5
CircleSize:4
OverallDifficulty:8
ApproachRate:9
SliderMultiplier:1.4
SliderTickRate:1

[TimingPoints]
0,500,4,2,0,50,1,0

[HitObjects]
100,100,1000,5,0
200,100,1250,1,0
300,200,1500,1,0
300,200,1750,1,0
100,300,2000,2,0,L|240:300,1,140
400,100,3000,2,0,P|430:160|400:220,2,140
256,192,4000,12,0,5000
50,50,5500,5,0
""" + "".join(f"{(i * 97) % 500},{(i * 53) % 380},{6000 + i * 150},1,0\n" for i in range(60))


def test_slider_paths_have_the_length_the_map_gives():
    assert SliderPath([(0, 0, (LINEAR, None)), (100, 0, None)], 250).position_at(1) == (250.0, 0.0)  # extended
    assert SliderPath([(0, 0, (LINEAR, None)), (100, 0, None)], 40).position_at(1) == (40.0, 0.0)    # cut
    curve = SliderPath([(0, 0, (BEZIER, None)), (50, 80, None), (120, 0, None)], 150)
    assert abs(curve.distance - 150) < 1e-9
    arc = SliderPath([(0, 0, (PERFECT, None)), (50, 50, None), (100, 0, None)], None)
    assert abs(arc.distance - 157.08) < 0.2  # half a circle of radius 50, as short straight pieces


def test_a_small_map_end_to_end():
    attrs, playable = lazerpp.map_attributes(SMALL_MAP, {})
    assert (attrs["hit_circle_count"], attrs["slider_count"], attrs["spinner_count"]) == (65, 2, 1)
    # circles and the spinner 1 each; a slider: head, ticks, repeats, tail
    assert attrs["max_combo"] == 66 + sum(len(o.nested) for o in playable.objects if o.kind == "slider")
    assert 1 < attrs["star_rating"] < 8
    assert sum(1 for o in playable.objects if o.stack) >= 1  # the two notes on one spot are stacked
    full = dict(accuracy=1.0, max_combo=attrs["max_combo"], great=68, ok=0, meh=0, miss=0, slider_tail_hit=2, large_tick_miss=0, mods={})
    best = lazerpp.score_pp(attrs, playable, full)["pp"]
    worse = lazerpp.score_pp(attrs, playable, dict(full, accuracy=0.95, great=58, ok=8, miss=2, max_combo=30))["pp"]
    assert best > worse > 0
    # harder mods give a harder map
    dt, _ = lazerpp.map_attributes(SMALL_MAP, {"DT": {}})
    hr, hr_playable = lazerpp.map_attributes(SMALL_MAP, {"HR": {}})
    assert dt["star_rating"] > attrs["star_rating"] and hr["star_rating"] > attrs["star_rating"]
    assert hr_playable.objects[0].y == 384 - 100  # Hard Rock flips the map
    # a mod the translation doesn't cover gets no number, never a wrong one
    assert lazerpp.score_pp(attrs, playable, dict(full, mods={"RX": {}})) is None
    # Flashlight needs the map worked out with Flashlight; given a map without it, no number rather than a wrong one
    assert lazerpp.score_pp(attrs, playable, dict(full, mods={"FL": {}})) is None


def test_flashlight_adds_to_the_map_and_the_play():
    plain, plain_playable = lazerpp.map_attributes(SMALL_MAP, {})
    fl, fl_playable = lazerpp.map_attributes(SMALL_MAP, {"FL": {}})
    hdfl, _ = lazerpp.map_attributes(SMALL_MAP, {"FL": {}, "HD": {}})
    assert plain["flashlight"] is None and fl["flashlight"] > 0
    assert hdfl["flashlight"] > fl["flashlight"]  # Hidden makes Flashlight harder
    assert fl["star_rating"] > plain["star_rating"]
    assert (fl["aim"], fl["speed"]) == (plain["aim"], plain["speed"])  # Flashlight leaves the other skills alone
    full = dict(accuracy=1.0, max_combo=fl["max_combo"], great=68, ok=0, meh=0, miss=0, slider_tail_hit=2, large_tick_miss=0)
    without = lazerpp.score_pp(plain, plain_playable, dict(full, mods={}))
    with_fl = lazerpp.score_pp(fl, fl_playable, dict(full, mods={"FL": {}}))
    assert with_fl["pp"] > without["pp"] and with_fl["flashlight"] > 0 and without["flashlight"] == 0
    # misses, a broken combo and lower accuracy all cost Flashlight pp
    worse = lazerpp.score_pp(fl, fl_playable, dict(full, mods={"FL": {}}, accuracy=0.95, great=58, ok=8, miss=2, max_combo=30))
    assert 0 < worse["flashlight"] < with_fl["flashlight"]


def test_the_core_command_gives_pp_and_reasons(tmp_path):
    (tmp_path / "m.osu").write_text(SMALL_MAP, encoding="utf-8")
    stats = {"great": 68, "ok": 0, "meh": 0, "miss": 0, "slider_tail_hit": 2}
    items = [
        {"id": "a", "map": str(tmp_path / "m.osu"), "mods": "[]", "accuracy": 1.0, "max_combo": 80, "statistics": json.dumps(stats)},
        {"id": "b", "map": str(tmp_path / "m.osu"), "mods": [{"acronym": "DT", "settings": {"speed_change": 1.3}}], "accuracy": 1.0, "max_combo": 80, "statistics": stats},
        {"id": "c", "map": str(tmp_path / "m.osu"), "mods": [{"acronym": "RX"}], "accuracy": 1.0, "max_combo": 80, "statistics": stats},
        {"id": "d", "map": str(tmp_path / "nope.osu"), "mods": [], "accuracy": 1.0, "max_combo": 80, "statistics": stats},
        {"id": "e", "map": str(tmp_path / "m.osu"), "mods": [], "accuracy": "x", "max_combo": 80, "statistics": stats},
        {"id": "f", "map": str(tmp_path / "m.osu"), "mods": [{"acronym": "FL"}], "accuracy": 1.0, "max_combo": 80, "statistics": stats},
    ]
    (tmp_path / "list.json").write_text(json.dumps(items), encoding="utf-8")
    p = subprocess.run([sys.executable, str(ROOT / "core" / "cli.py"), "pp-many", "--list", str(tmp_path / "list.json")], capture_output=True, text=True)
    out = json.loads(p.stdout.strip())
    assert out["ok"] and out["lazer_version"] == lazerpp.LAZER_VERSION
    by = {r["id"]: r for r in out["results"]}
    assert by["a"]["pp"] > 0 and by["b"]["pp"] > by["a"]["pp"]
    assert (by["c"]["pp"], by["c"]["why"]) == (None, "mod")
    assert by["f"]["pp"] > by["a"]["pp"]  # the same play with Flashlight
    assert (by["d"]["pp"], by["d"]["why"]) == (None, "map")
    assert (by["e"]["pp"], by["e"]["why"]) == (None, "score")


@pytest.mark.skipif(not HAVE_PP, reason="OOPS_TEST_DATA with expected-pp.json is not set")
def test_pp_matches_lazer_on_real_plays():
    data = Path(DATA)
    scores = {s["online_id"]: s for s in json.loads((data / "expected-scores.json").read_text())["scores"]}
    plays = json.loads((data / "expected-pp.json").read_text())["plays"]
    assert len(plays) >= 15
    worst = 0.0
    for p in plays:
        s = scores[p["online_id"]]
        mods = {m["acronym"]: m.get("settings", {}) for m in json.loads(s["mods"] or "[]")}
        attrs, playable = lazerpp.map_attributes((data / p["map_file"]).read_bytes().decode("utf-8-sig"), mods)
        st = json.loads(s["statistics"])
        got = lazerpp.score_pp(attrs, playable, dict(accuracy=s["accuracy"], max_combo=s["max_combo"], great=st["great"], ok=st["ok"], meh=st["meh"], miss=st["miss"],
                                                     slider_tail_hit=st.get("slider_tail_hit", 0), large_tick_miss=st.get("large_tick_miss", 0), mods=mods))
        worst = max(worst, abs(got["pp"] - p["lazer_pp"]))
    assert worst <= 0.02, f"worst difference from lazer: {worst:.3f} pp"
