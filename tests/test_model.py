"""The model's core inside the app: the release it ships, the reference check, and the commands the app runs."""
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
CLI = ROOT / "core" / "cli.py"
DATA = os.environ.get("OOPS_TEST_DATA")
REFERENCE = Path(DATA) / "reference" / "fit-v16" if DATA else None
HAVE_REFERENCE = bool(REFERENCE) and (REFERENCE / "reference.json").is_file()


def call(*args):
    p = subprocess.run([sys.executable, str(CLI), *args], capture_output=True, text=True)
    lines = p.stdout.strip().splitlines()
    assert len(lines) == 1, p.stdout + p.stderr
    return p.returncode, json.loads(lines[0])


def test_the_release_is_plain_data_and_the_core_names_it():
    folder = ROOT / "core" / "release" / "fit-v16"
    assert sorted(f.name for f in folder.iterdir()) == ["boards.json", "mods.json", "rulers.json", "skills.json"]
    for f in folder.iterdir():
        json.loads(f.read_text(encoding="utf-8"))
    code, out = call("version")
    assert code == 0 and out["stamp"]["model"] == "fit v16"
    assert out["stamp"]["core_version"].count(".") == 2
    assert "fit v16" in out["stamp_text"] and "numpy" in out["stamp_text"]


def test_no_replay_or_beatmap_is_in_the_repository():
    tracked = subprocess.run(["git", "ls-files"], cwd=ROOT, capture_output=True, text=True).stdout.split("\n")
    assert not [f for f in tracked if f.lower().endswith((".osr", ".osu", ".realm"))]


@pytest.mark.skipif(not HAVE_REFERENCE, reason="OOPS_TEST_DATA with reference/fit-v16 is not set")
def test_the_reference_check_passes():
    code, out = call("reference-check", "--reference", str(REFERENCE), "--maps", str(REFERENCE / "maps"))
    assert code == 0 and out["passed"] is True, out
    assert out["log"][-1] == "REFERENCE CHECK PASSED"


@pytest.mark.skipif(not HAVE_REFERENCE, reason="OOPS_TEST_DATA with reference/fit-v16 is not set")
def test_the_reference_check_fails_when_a_number_is_changed(tmp_path):
    import shutil

    bad = tmp_path / "reference"
    shutil.copytree(REFERENCE, bad, ignore=shutil.ignore_patterns("maps"))
    levels = json.loads((bad / "levels.json").read_text())
    levels["boards"]["general"]["level"] += 1.0
    (bad / "levels.json").write_text(json.dumps(levels))
    code, out = call("reference-check", "--reference", str(bad), "--maps", str(REFERENCE / "maps"))
    assert code == 0 and out["passed"] is False


@pytest.mark.skipif(not DATA, reason="OOPS_TEST_DATA is not set")
def test_plays_are_valued_maps_are_cached_and_levels_follow(tmp_path):
    data = Path(DATA)
    scores = {s["replay_hash"]: s for s in json.loads((data / "expected-scores.json").read_text())["scores"]}
    picks = [p for p in json.loads((data / "picks.json").read_text()) if (data / p["map_file"]).is_file()]
    items = [{"id": p["replay_hash"], "replay": str(data / p["replay_file"]), "map": str(data / p["map_file"]), "mods": scores.get(p["replay_hash"], {}).get("mods", "[]")} for p in picks]  # a play lazer has no mods for: the replay itself says
    items.insert(1, {"id": "gone", "replay": str(tmp_path / "nope"), "map": str(tmp_path / "nope"), "mods": "[]"})
    (tmp_path / "list.json").write_text(json.dumps(items), encoding="utf-8")
    cache = tmp_path / "cache"
    code, out = call("score-many", "--list", str(tmp_path / "list.json"), "--cache", str(cache))
    assert code == 0 and out["ok"]
    by = {r["id"]: r for r in out["results"]}
    assert "error" in by["gone"]  # one bad play doesn't stop the rest
    good = [r for r in out["results"] if "header" in r]
    assert len(good) == len(picks)
    for r in good:
        assert r["header"]["judged"] is True and r["header"]["replay_sha256"] == r["id"]
        assert r["map_key"][0] == r["header"]["map_sha256"]
        assert "notes" not in r
        assert "wrong_note_misses" in r["header"] and "notelocks" not in r["header"]
    assert any(r["boards"].get("general", {}).get("counts") for r in good)
    # one summary per map and mod combination, without the big tables
    keys = {json.dumps(r["map_key"]) for r in good}
    assert {json.dumps(m["key"]) for m in out["maps"]} == keys
    assert all("expected" not in m and "notes" not in m and "map_level" in m for m in out["maps"])
    # the full entries are in the cache, compressed, one file each
    files = [f for f in cache.rglob("*.json.gz") if f.parent.parent.name != "judged"]  # the map entries; the judged plays are kept beside them
    assert len(files) == len(keys)
    # a second run finds every map in the cache and gives the same values
    code, again = call("score-many", "--list", str(tmp_path / "list.json"), "--cache", str(cache))
    assert [r.get("boards") for r in again["results"]] == [r.get("boards") for r in out["results"]]
    assert len([f for f in cache.rglob("*.json.gz") if f.parent.parent.name != "judged"]) == len(files)
    # levels from the stored plays; a play on a map that isn't ranked is left out, with the reason
    # the status goes in as lazer's own number (1 ranked, 4 loved); a play with no known status waits
    facts = {r["id"]: {"map_status": 1, "signed_in": True} for r in good}
    facts[good[0]["id"]]["map_status"] = 4
    facts[good[1]["id"]]["map_status"] = None
    (tmp_path / "plays.json").write_text(json.dumps({"plays": good, "facts": facts, "as_of": None}), encoding="utf-8")
    code, lv = call("levels", "--plays", str(tmp_path / "plays.json"), "--cache", str(cache))
    assert code == 0 and lv["ok"]
    assert [b["id"] for b in lv["board_list"]][0] == "general" and len(lv["board_list"]) == 9
    assert [b["name"] for b in lv["board_list"]][2] == "Cursor control"  # the release's own name for aim_control
    # nothing asked for beyond ranked and approved: the answer says so, and lists what the release lets a player add
    assert lv["also_statuses"] == [] and "loved" in lv["addable_map_statuses"] and "graveyard" in lv["addable_map_statuses"]
    assert "counted_map_statuses" not in lv and "map_status" in lv["reasons"].get(good[0]["id"], [])
    # each play's timing against what the model expected of it on that map (core 1.0.17): one record per play with a table
    assert {t["replay_sha256"] for t in lv["timing"]} == {r["id"] for r in good}
    assert all({"unstable_rate", "expected_unstable_rate", "ratio", "few_plays_before", "not_compared"} <= set(t) for t in lv["timing"])
    assert any(t["ratio"] is not None and 0.2 < t["ratio"] < 5 for t in lv["timing"])
    # the Settings switch (iyc 2026-12-07): Loved maps count as well, in levels and lists alike; a name the
    # release does not allow is dropped here and never reaches the core
    (tmp_path / "plays-also.json").write_text(json.dumps({"plays": good, "facts": facts, "as_of": None, "also_statuses": ["loved", "ranked", "made up"]}), encoding="utf-8")
    code, also = call("levels", "--plays", str(tmp_path / "plays-also.json"), "--cache", str(cache))
    assert code == 0 and also["ok"] and also["also_statuses"] == ["loved"]
    assert set(also["counted_map_statuses"]) == {"ranked", "approved", "loved"}
    assert "map_status" not in also["reasons"].get(good[0]["id"], [])
    assert "map_status_unknown" in also["reasons"].get(good[1]["id"], [])  # an unknown status still waits
    marked = [e for b in also["boards"].values() for e in (b.get("series") or []) if e["replay_sha256"] == good[0]["id"]]
    assert marked and all(e["outside_ranked"] and e["map_status"] == "loved" for e in marked)
    assert all(not e["outside_ranked"] for b in also["boards"].values() for e in (b.get("series") or []) if e["replay_sha256"] != good[0]["id"])
    # the maps' tables were copied into one file; with it the levels come out the same without any map entry
    side = list(cache.rglob("levels-tables.json.gz"))
    assert len(side) == 1 and side[0].parent == files[0].parent.parent
    hidden = tmp_path / "hidden"
    files[0].parent.parent.rename(hidden)
    side[0].parent.mkdir(parents=True)
    (hidden / side[0].name).rename(side[0])
    code, again_lv = call("levels", "--plays", str(tmp_path / "plays.json"), "--cache", str(cache))
    assert code == 0 and again_lv["boards"] == lv["boards"] and again_lv.get("left_out") == lv.get("left_out")
    # a damaged copy is ignored: plays whose map entry is gone are then left out, and nothing breaks
    side[0].write_bytes(b"not a file")
    code, without = call("levels", "--plays", str(tmp_path / "plays.json"), "--cache", str(cache))
    assert code == 0 and without["ok"] and without["boards"] != lv["boards"]
    side[0].unlink()
    side[0].parent.rmdir()
    hidden.rename(files[0].parent.parent)
    assert "map_status" in lv["reasons"][good[0]["id"]]
    assert "map_status_unknown" in lv["reasons"][good[1]["id"]]
    general = lv["boards"]["general"]
    assert general["plays_counted"] >= 1 and general["level"] > 100
    assert len(general["series"]) == general["plays_counted"]
    assert general["enough"] is False and lv["min_plays"] == 20
    # the leaderboard number (the decaying sum) is the core's own, with its settings from the release
    board = general["leaderboard"]
    rule = json.loads((ROOT / "core" / "release" / "fit-v16" / "boards.json").read_text())["leaderboard"]
    assert (board["decay"], board["best_play_per"], board["value_field"]) == (rule["decay"], rule["best_play_per"], rule["value_field"])
    # a play enters the list with its own value (core 1.0.20: the 1% per miss rule is cut from the lists, iyc 2026-12-09)
    assert board["value_field"] == "value"
    own = {r["id"]: r["boards"]["general"]["value"] for r in good if r["boards"].get("general")}
    assert board["ranked"] and all(abs(e["value"] - own[e["replay_sha256"]]) < 1e-6 and e["value"] == e["value_before_rule"] for e in board["ranked"])
    assert board["entries"] == len(board["ranked"]) >= 1
    assert abs(board["total"] - sum(e["adds"] for e in board["ranked"])) < 1e-6
    assert [e["rank"] for e in board["ranked"]] == list(range(1, board["entries"] + 1))
    # its history comes with the level's: the total after each counted play, never going down
    totals = [p["leaderboard"] for p in general["series"]]
    assert totals == sorted(totals) and abs(totals[-1] - board["total"]) < 1e-6


@pytest.mark.skipif(not DATA, reason="OOPS_TEST_DATA is not set")
def test_plays_carry_a_stats_block_and_groups_of_them_become_graph_numbers(tmp_path):
    data = Path(DATA)
    picks = [p for p in json.loads((data / "picks.json").read_text()) if (data / p["map_file"]).is_file()]
    items = [{"id": p["replay_hash"], "replay": str(data / p["replay_file"]), "map": str(data / p["map_file"]), "mods": "[]"} for p in picks]
    (tmp_path / "list.json").write_text(json.dumps(items), encoding="utf-8")
    code, out = call("score-many", "--list", str(tmp_path / "list.json"), "--cache", str(tmp_path / "cache"))
    blocks = {r["id"]: r["stats"] for r in out["results"] if r.get("stats")}
    assert len(blocks) == len(picks)  # every play with board values has one
    assert all(len(json.dumps(b)) < 20000 for b in blocks.values())  # small enough to keep for every play
    ids = list(blocks)
    # each block is sent once, however many groups it is in; a group can name a play that has no block
    asked = {"blocks": blocks, "groups": [{"id": "all", "plays": ids}, {"id": "first", "plays": ids[:1] + ["no-such-play"]}, {"id": "none", "plays": []}], "levels": {"all": {"aim": 500}}}
    (tmp_path / "in.json").write_text(json.dumps(asked), encoding="utf-8")
    code, got = call("skill-stats", "--input", str(tmp_path / "in.json"))
    assert code == 0 and got["ok"] and got["core_version"].count(".") == 2
    groups = {g["id"]: g for g in got["groups"]}
    assert (groups["all"]["plays"], groups["first"]["plays"], groups["none"]["plays"]) == (len(ids), 1, 0)
    boards = groups["all"]["boards"]
    # the fields the skill pages draw
    assert 0 < boards["aim"]["offset_pct_of_radius"] < 100
    assert "by_difficulty" not in boards["aim"]  # graph 3 was dropped at core 1.0.12
    assert {"top_speed", "press_speed", "press_share_of_top", "hardest_braking"} <= set(boards["aim_control"]["cursor"])
    assert boards["speed"]["by_bpm"] and boards["speed"]["peak_bpm_five_hits"] > 100
    # the player's own approach-rate comfort (core 1.0.19): two curves, plain and Hidden, in the shape the screens draw
    comfort = boards["reading"]["ar_comfort"]
    assert {"plain", "hidden", "miss_bar", "timing_bar"} <= set(comfort)
    for curve in (comfort["plain"], comfort["hidden"]):
        assert {"notes", "middle_low", "middle_high", "comfort_low", "comfort_high", "enough_low", "enough_high", "by_ar"} <= set(curve)
        assert all({"low", "high", "notes", "miss_cost", "miss_cost_smooth", "timing_cost_smooth", "in_middle"} <= set(row) for row in curve["by_ar"])
    assert comfort["plain"]["notes"] + comfort["hidden"]["notes"] > 1000
    assert (groups["none"]["boards"].get("reading") or {}).get("ar_comfort") is None  # no plays: nothing to draw
    # the limits of the Speed page (core 1.0.14): every kind of tapping, both keys together and each key, and the rule used
    limit = boards["speed"]["limit"]
    kinds = [k + key for k in ("bursts", "streams", "long_streams", "single_tap") for key in ("", "_key_1", "_key_2")]
    assert set(kinds) | {"rule"} == set(limit) and {"timing_drop", "miss_factor", "step_bpm", "min_notes"} <= set(limit["rule"])
    for k in kinds:
        assert limit[k]["timing_status"] in ("found", "not_reached", "too_few")
        assert limit[k]["miss_status"] in (("not_measured",) if k.startswith("single_tap") else ("found", "not_reached", "too_few"))
        assert (limit[k]["timing_limit_bpm"] is not None) == (limit[k]["timing_status"] == "found")
    assert {"up_to_20", "from_21_to_60", "from_61", "by_length", "comfort_bpm"} <= set(boards["streams"])
    assert {"miss_zone", "hit_landing", "hit_grid", "by_spacing", "comfort_spacing_radii"} <= set(boards["spaced_streams"])
    assert {"funky", "plain"} <= set(boards["finger_control"])
    assert {"by_approach_rate", "by_clutter", "by_difficulty", "by_overlap", "hidden"} <= set(boards["reading"])
    assert "tails_dropped_share" in boards["slider_tech"] and "head_minus_circle_unstable_rate" in boards["slider_tech"]


@pytest.mark.skipif(not DATA, reason="OOPS_TEST_DATA is not set")
def test_a_map_can_be_scored_on_its_own_with_every_field():
    data = Path(DATA)
    pick = next(p for p in json.loads((data / "picks.json").read_text()) if (data / p["map_file"]).is_file())
    code, out = call("map", "--map", str(data / pick["map_file"]), "--mods", '[{"acronym":"HD"},{"acronym":"DT","settings":{"speed_change":1.25}}]', "--cache", "unused")
    entry = out["entry"]
    assert code == 0 and entry["scored"] and entry["key"][1] == "HDDT" and "1.25" in entry["key"][2]
    assert entry["notes_detail"] == "all" and len(entry["notes"]) > 100
    # fit v15 reduced has one ruler for all misses: one number per note, not five
    assert len(entry["notes"]["hard_any"]) == len(entry["notes"]["note_idx"]) and "hard_aim" not in entry["notes"]
    # what the screens need for points and miss chances comes with it, from the release
    assert out["points"]["per_level"] > 100 and out["points"]["reference_level"] < 0
    assert out["kinds"] == ["any"]
    assert out["kinds_of_board"]["aim"] == ["any"] and len(out["board_list"]) == 9
    # the same map from a replay's own mods
    code, same = call("map", "--map", str(data / pick["map_file"]), "--replay", str(data / pick["replay_file"]), "--cache", "unused")
    assert code == 0 and same["entry"]["scored"] and same["entry"]["key"][0] == entry["key"][0]


@pytest.mark.skipif(not DATA, reason="OOPS_TEST_DATA is not set")
def test_the_timing_the_model_expects_comes_with_a_level():
    data = Path(DATA)
    pick = next(p for p in json.loads((data / "picks.json").read_text()) if (data / p["map_file"]).is_file())
    ask = lambda levels: call("map", "--map", str(data / pick["map_file"]), "--mods", "", "--cache", "unused", "--levels", levels)[1]["timing"]
    low, high = ask("300"), ask("900")
    notes = low["notes"]
    assert {"note_idx", "spread_ms", "p_300", "p_100", "p_50", "p_miss", "marks", "level_timing"} <= set(notes)
    assert len(notes["spread_ms"]) == len(notes["note_idx"]) == low["map"]["notes"] > 100
    assert all(abs(a + b + c - 1) < 1e-3 for a, b, c in zip(notes["p_300"], notes["p_100"], notes["p_50"]))
    # a better player is expected to time tighter, miss less and score higher
    assert high["map"]["expected_unstable_rate"] < low["map"]["expected_unstable_rate"]
    assert high["map"]["expected_misses"] < low["map"]["expected_misses"] and high["map"]["expected_accuracy"] > low["map"]["expected_accuracy"]
    # a level per board is taken too; a board left out falls back as the core decides
    mine = ask(json.dumps({"general": 600, "aim": 640, "streams": 480}))
    assert mine["map"]["notes"] == low["map"]["notes"] and 0 < mine["map"]["expected_accuracy"] <= 1
    code, bad = call("map", "--map", str(data / pick["map_file"]), "--mods", "", "--cache", "unused", "--levels", '"high"')
    assert code != 0 or not bad.get("ok")


def test_trend_figures_come_from_the_core(tmp_path):
    """The Timing page's trend figures (core 1.0.17): the app sends points over time and draws what comes back."""
    day = 86400
    falling = [[1_700_000_000 + i * 2 * day, 200 - i * 2 + (3 if i % 2 else -3)] for i in range(20)]
    few = falling[:5]
    (tmp_path / "trend.json").write_text(json.dumps({"series": {
        "falling": {"points": falling, "reference_time": falling[0][0], "lower_is_better": True},
        "few": {"points": few},
        "none": {"points": []},
    }}), encoding="utf-8")
    code, out = call("trend", "--input", str(tmp_path / "trend.json"))
    assert code == 0 and out["ok"]
    f = out["series"]["falling"]
    assert f["enough"] and f["points"] == 20 and -40 < f["per_month"] < -20
    assert f["best"] <= f["latest"] <= f["at_reference"]
    # too few points for a figure: the core says so and gives none; the screen draws the points alone
    for name in ("few", "none"):
        t = out["series"][name]
        assert t["enough"] is False and t["per_month"] is None and t["latest"] is None and t["best"] is None


def test_the_trainer_keeps_the_alike_numbers_and_the_release_rule_matches_the_worked_pairs():
    """Round 13: the numbers for how alike two maps are travel with a map's rating, and the release's rule on
    them gives the distances the model session worked out (reference/alike-pairs.json in the test data)."""
    sys.path.insert(0, str(ROOT / "core"))
    import cli
    import oops

    entry = {"scored": True, "map_level": {"aim": 512.34}, "counts": {"aim": True}, "map_level_low_confidence": {}, "alike": {"notes": 7}}
    assert cli.trainer_summary(entry)["alike"] == {"notes": 7}
    assert "alike" not in cli.trainer_summary({**entry, "alike": None})
    if not HAVE_REFERENCE or not (REFERENCE / "alike-pairs.json").is_file():
        pytest.skip("OOPS_TEST_DATA with reference/fit-v16/alike-pairs.json is not set")
    rel = cli.release()
    pairs = json.loads((REFERENCE / "alike-pairs.json").read_text())
    pairs = pairs["pairs"] if isinstance(pairs, dict) else pairs
    assert len(pairs) == 12
    for p in pairs:
        assert abs(oops.alike_distance(p["a"], p["b"], rel) - p["distance"]) < 1e-5


def test_the_map_command_gives_the_rows_by_skill_as_the_core_worked_them(tmp_path):
    """Round 14 (from core 1.0.22): with levels, the map command also answers with the core's expected_by_skill,
    untouched: the same numbers the core gives when asked directly, for the first reference play with every
    board at 700."""
    if not HAVE_REFERENCE:
        pytest.skip("OOPS_TEST_DATA with reference/fit-v16 is not set")
    sys.path.insert(0, str(ROOT / "core"))
    import cli
    import oops

    ref = json.loads((REFERENCE / "reference.json").read_text())["plays"][0]
    maps = [m for m in (REFERENCE / "maps").glob("*.osu") if hashlib.md5(m.read_bytes()).hexdigest() == ref["map_md5"]]
    assert len(maps) == 1
    _, out = call("map", "--replay", str(REFERENCE / ref["replay"]), "--map", str(maps[0]), "--cache", str(tmp_path), "--levels", "700")
    assert out["ok"] and out["timing"]["scored"]
    by = out["by_skill"]
    assert by["scored"] and by["core_version"] == oops.CORE_VERSION and len(by["notes"]["note_idx"]) == 767
    # the core asked directly, the way the command asks it
    rel = cli.release()
    osr, osu = (REFERENCE / ref["replay"]).read_bytes(), maps[0].read_bytes()
    key = oops.replay_key(osr, osu)
    entry = oops.score_map(osu, key[1], key[2], rel, notes="all")
    direct = oops.expected_by_skill(entry, 700.0, rel, play=oops.score_play(osr, osu, rel, map_entry=entry, notes=True))
    boards = ["aim", "aim_control", "speed", "streams", "spaced_streams", "finger_control", "reading"]
    for board in boards:
        got, want = by["map"][board], direct["map"][board]
        assert got["notes"] == want["notes"] > 0
        assert abs(got["misses"] - want["misses"]) < 1e-9 and abs(got["timing"] - want["timing"]) < 1e-9
        assert len(by["notes"]["boards"][board]["misses"]) == 767
    assert abs(by["map"]["leftover"]["misses"] - direct["map"]["leftover"]["misses"]) < 1e-9
    assert by["map"]["slider_tech"]["sliders"] == direct["map"]["slider_tech"]["sliders"] == 211
    assert by["map"]["earlier_misses"] == pytest.approx(direct["map"]["earlier_misses"])
    # the play was passed (the replay), so the row "earlier misses, this play" is filled
    assert len(by["notes"]["earlier_misses"]["added_play"]) == 767
    # a map alone has no play: that row is empty, the rest is the same
    alone = call("map", "--map", str(maps[0]), "--mods", "", "--cache", str(tmp_path), "--levels", "700")[1]["by_skill"]
    assert alone["notes"]["earlier_misses"]["added_play"] is None and alone["map"]["aim"]["misses"] == by["map"]["aim"]["misses"]

def test_an_older_models_cached_maps_are_removed_and_nothing_else(tmp_path):
    """Every model and core version keeps its map entries in a folder of its own, never read again once the
    version moves. Working the levels out removes those folders, and only those."""
    sys.path.insert(0, str(ROOT / "core"))
    import cli

    cache = tmp_path / "model-cache"
    now = cli.entry_file(cache, ["", "", ""]).parent.parent
    old = [cache / "fitv15-1.0.20-f1-np2", cache / "fitv14-1.0.15-f1-np1"]
    other = cache / "something else"
    for d in [now, *old, other]:
        (d / "ab").mkdir(parents=True)
        (d / "ab" / "entry.json.gz").write_bytes(b"x" * 100)
    (cache / "a-file-1.0.0-f1-np2").write_text("not a folder")
    assert cli.forget_old_caches(cache) == 2
    assert now.is_dir() and (now / "ab" / "entry.json.gz").is_file()
    assert not any(d.exists() for d in old)
    assert other.is_dir() and (cache / "a-file-1.0.0-f1-np2").is_file()
    assert cli.forget_old_caches(cache) == 0
    assert cli.forget_old_caches(tmp_path / "not there") == 0
    # the levels command does it on the way
    old[0].mkdir()
    status, out = call("levels", "--plays", str(tmp_path / "plays.json"), "--cache", str(cache)) if (tmp_path / "plays.json").write_text(json.dumps({"plays": [], "facts": {}, "as_of": None})) else (None, None)
    assert out["ok"] and out["old_caches_removed"] == 1 and not old[0].exists()


def test_version_passes_on_the_rule_for_how_alike_two_maps_are():
    """The similar map hotkey applies the release's rule as written (iyc 2026-12-09), so `version` hands it
    over exactly as boards.json has it: nothing added, nothing left out."""
    code, out = call("version")
    assert code == 0
    boards = json.loads((ROOT / "core" / "release" / "fit-v16" / "boards.json").read_text(encoding="utf-8"))
    assert out["map_alike"] == boards["map_alike"] and out["map_alike"]["level_boards"]


@pytest.mark.skipif(not DATA, reason="OOPS_TEST_DATA is not set")
def test_the_prediction_call_runs_from_kept_judged_plays_and_predicts_on_demand(tmp_path, monkeypatch):
    """The app's side of the prediction call (round 15): judging keeps the judged play, the own numbers are
    made from the kept plays and survive being stored as JSON, a block of plays gets predicted and played,
    and maps are predicted on demand. Every number is compared with the core asked directly."""
    sys.path.insert(0, str(ROOT / "core"))
    import cli
    import oops

    data = Path(DATA)
    # the real sizes: own numbers from the latest 600 complete plays, none under 50. The handful of test plays is under that.
    code, v = call("version")
    assert v["prediction"] == {"on": True, "own_plays": 600, "remake_after": 25, "block": 25, "min_earlier": 50}
    # the usual range of the shape: the seven pairs the model session measured for fit v16, unless the release brings its own
    assert v["shape_range"]["boards"]["Streams"] == [1.06, 1.70] and v["shape_range"]["min_misses_expected"] == 50 and len(v["shape_range"]["boards"]) == 7
    assert cli.shape_range("fit-v17", {}) is None and cli.shape_range("fit-v16", {"shape_range": {"boards": {"Aim": [0.9, 1.1]}}})["boards"] == {"Aim": [0.9, 1.1]}
    monkeypatch.setenv("OOPS_PREDICTION_TEST", "2,2,1")
    picks = [p for p in json.loads((data / "picks.json").read_text()) if (data / p["map_file"]).is_file()]
    items = [{"id": p["replay_hash"], "replay": str(data / p["replay_file"]), "map": str(data / p["map_file"]), "mods": "[]", "played_ts": p["date"]} for p in picks]
    cache = tmp_path / "cache"
    (tmp_path / "list.json").write_text(json.dumps(items))
    code, out = call("score-many", "--list", str(tmp_path / "list.json"), "--cache", str(cache))
    assert code == 0 and all("notes" not in r for r in out["results"])  # the per-note lists still stay out of the answer
    scored = [r["id"] for r in out["results"] if r.get("boards")]
    kept = sorted(cache.glob("*/judged/*/*.json.gz"))
    assert len(scored) >= 3 and len(kept) >= len(scored)
    assert max(f.stat().st_size for f in kept) < 40_000  # a few KB a play: six fields, not the whole judged play

    # the own numbers, from the newer plays only; one play's kept file is lost on the way and made again
    items.sort(key=lambda i: -i["played_ts"])
    use = [i for i in items if i["id"] in scored]
    earlier, block = use[1:], use[:1]
    kept[0].unlink()
    (tmp_path / "own.json").write_text(json.dumps({"plays": earlier, "shape": True}))
    code, got = call("own-numbers", "--request", str(tmp_path / "own.json"), "--cache", str(cache))
    assert code == 0 and got["plays_given"] == len(earlier) and got["plays_read"] + got["stopped_early"] == len(earlier) and got["plays_read"] >= 2 and got["skipped"] == []
    assert len(sorted(cache.glob("*/judged/*/*.json.gz"))) == len(kept)
    own = got["own"]
    assert own["model"] == "fit v16" and own["core_version"] == oops.CORE_VERSION and set(got["shape"]) >= {"Aim", "Streams"}
    rel = cli.release()
    direct = [cli.prediction_play(i, str(cache), rel)[0] for i in earlier]
    assert json.loads(json.dumps(cli.clean(oops.own_numbers(direct, rel)))) == own

    # with the real sizes these few plays are too few for own numbers, and the answer says so
    monkeypatch.delenv("OOPS_PREDICTION_TEST")
    code, few = call("own-numbers", "--request", str(tmp_path / "own.json"), "--cache", str(cache))
    assert code == 0 and few["own"] is None and few["reason"] == "too_few_complete_plays" and few["plays_read"] == got["plays_read"]
    monkeypatch.setenv("OOPS_PREDICTION_TEST", "2,2,1")

    # a play nobody can read is named and the rest goes on
    (tmp_path / "bad.json").write_text(json.dumps({"plays": [{"id": "nope", "replay": str(tmp_path / "x.osr"), "map": str(tmp_path / "x.osu")}] + earlier}))
    code, bad = call("own-numbers", "--request", str(tmp_path / "bad.json"), "--cache", str(cache))
    assert code == 0 and [s["id"] for s in bad["skipped"]] == ["nope"] and bad["own"] == own

    # predicted and played for the block, with own numbers from the plays before it
    (tmp_path / "block.json").write_text(json.dumps({"own": own, "plays": block}))
    code, pp = call("predict-plays", "--request", str(tmp_path / "block.json"), "--cache", str(cache))
    assert code == 0 and len(pp["results"]) == 1
    r = pp["results"][0]
    play = cli.prediction_play(block[0], str(cache), rel)[0]
    want = json.loads(json.dumps(cli.clean(oops.predict(play["map_entry"], own, rel))))
    assert r["predicted"]["predicted_for_this_player"] == want["predicted_for_this_player"] and r["predicted"]["expected_at_these_levels"] == want["expected_at_these_levels"]
    assert "next_attempts" not in r["predicted"]  # played less predicted is read against the prediction without the attempts part
    assert r["played"] == json.loads(json.dumps(cli.clean(oops.played_result(play["map_entry"], play["judged"], rel)))) and r["played"]["complete"] in (True, False)
    assert set(r["played"]) >= {"accuracy", "misses", "ur", "n100", "n50", "tails_dropped", "ticks_missed"}

    # core 1.0.25: the game's own accuracy beside the note-results one, on both sides and as played; and the core's word on confidence
    assert own["core_version"] == "1.0.25" and r["predicted"]["confidence"] == {"level": "normal", "reasons": []}
    for marks in (r["predicted"]["expected_at_these_levels"], r["predicted"]["predicted_for_this_player"], r["played"]):
        assert 0 < marks["game_accuracy"] <= 100 and marks["game_accuracy"] != marks["accuracy"]
    # the played result alone, for a play with too few plays before it for own numbers
    (tmp_path / "alone.json").write_text(json.dumps({"own": None, "plays": block}))
    code, alone = call("predict-plays", "--request", str(tmp_path / "alone.json"), "--cache", str(cache))
    assert code == 0 and alone["results"][0]["predicted"] is None and alone["results"][0]["played"] == r["played"]
    # the earlier attempts as the core takes them since 1.0.25
    done = {"predicted": r["predicted"], "played": dict(r["played"], complete=True)}
    oldest = {"predicted": None, "played": dict(r["played"], complete=True)}
    assert cli.earlier_attempts([]) == [] and cli.earlier_attempts([done, {"predicted": None, "played": None}]) is None  # one not worked through yet: not known
    got_attempts = cli.earlier_attempts([oldest, done, {"predicted": r["predicted"], "played": dict(r["played"], complete=False)}])
    assert got_attempts[0] is None and set(got_attempts[1]) == {"accuracy", "misses", "ur"} and len(got_attempts) == 2  # the one that stopped early is passed over
    assert cli.played_less_predicted(dict(r["played"], ur=None), r["predicted"])["ur"] is None
    counted = oops.predict(play["map_entry"], own, rel, earlier_attempts=got_attempts)["next_attempts"][0]
    assert counted["earlier_attempts"] == 2  # the oldest play counts as an attempt; only the other one moves the offset

    # on demand: one map without and one with earlier attempts, and one that is no map at all
    (tmp_path / "junk.osu").write_text("not a map")
    less = {k: r["played"][k] - r["predicted"]["predicted_for_this_player"][k] for k in ("accuracy", "misses", "ur")}
    maps = [{"id": "a", "map": block[0]["map"], "mods": "", "earlier_attempts": None}, {"id": "b", "map": block[0]["map"], "mods": "", "earlier_attempts": [less]},
            {"id": "c", "map": block[0]["map"], "mods": "DT", "earlier_attempts": []}, {"id": "d", "map": str(tmp_path / "junk.osu"), "mods": ""}]
    (tmp_path / "maps.json").write_text(json.dumps({"own": own, "by_skill": True, "next_attempts": 2, "maps": maps}))
    code, pm = call("predict-maps", "--request", str(tmp_path / "maps.json"), "--cache", str(cache))
    assert code == 0
    a, b, c, d = (next(x for x in pm["results"] if x["id"] == i) for i in "abcd")
    assert "next_attempts" not in a["prediction"] and "by_skill" in a["prediction"]["expected_at_these_levels"]
    assert len(b["prediction"]["next_attempts"]) == 2 and c["prediction"]["key"][1] == "DT" and "next_attempts" in c["prediction"]
    assert c["prediction"]["predicted_for_this_player"]["accuracy"] != a["prediction"]["predicted_for_this_player"]["accuracy"]
    assert "prediction" not in d and (d.get("reason") or d.get("error"))

    # the pp of the score the model expects, on both sides: the pp formula on the expected counts as they are
    import lazerpp
    osu_bytes = Path(block[0]["map"]).read_bytes()
    for got_map, mods_text in ((a, ""), (c, "DT")):
        sides = [got_map["prediction"]["expected_at_these_levels"], got_map["prediction"]["predicted_for_this_player"]]
        assert [x["pp"] for x in sides] == cli.prediction_pp(osu_bytes, mods_text, sides) and all(x["pp"] > 1 for x in sides)
    worse = dict(a["prediction"]["predicted_for_this_player"], misses=a["prediction"]["predicted_for_this_player"]["misses"] + 5)
    assert cli.prediction_pp(osu_bytes, "", [worse])[0] < a["prediction"]["predicted_for_this_player"]["pp"] < c["prediction"]["predicted_for_this_player"]["pp"] * 10
    # the core's slider ticks and the pp formula's large ticks are the same things: a slider's ticks and repeats
    entry = cli.map_entry(str(cache), osu_bytes, "", "")[0]
    _, playable = lazerpp.map_attributes(osu_bytes.decode("utf-8-sig", errors="replace"), {})
    in_formula = sum(1 for o in playable.objects for part in o.nested if part.kind in ("tick", "repeat"))
    assert sum(t or 0 for t in entry["notes"]["ticks_and_repeats"]) == in_formula

    # own numbers of another model are refused by the core, and the app hears it per map
    (tmp_path / "old.json").write_text(json.dumps({"own": dict(own, model="fit v15"), "maps": maps[:1]}))
    code, old = call("predict-maps", "--request", str(tmp_path / "old.json"), "--cache", str(cache))
    assert code == 0 and "make them again" in old["results"][0]["error"]

    # what a repeat is worth: the core's answer, passed on
    history = [{"earlier_attempts": 0, **less}, {"earlier_attempts": 1, **less}]  # here the core takes how many, not the list
    (tmp_path / "hist.json").write_text(json.dumps({"history": history}))
    code, ol = call("own-learning", "--request", str(tmp_path / "hist.json"))
    assert code == 0 and ol["learning"] == json.loads(json.dumps(cli.clean(oops.own_learning(history, rel))))
