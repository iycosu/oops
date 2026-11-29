"""Checks the replay and beatmap file readers against real files.

The files and the expected results are private test data, found through the
OOPS_TEST_DATA environment variable (see test_lazer_reader.py). The expected
results in `expected-files.json` were produced by the project's earlier
script, so this test shows the carried-over readers give the same output.
"""

import json
import os
import unittest

from core import osr, osu
from lazer_reader import LazerData

DATA = os.environ.get("OOPS_TEST_DATA")


def plain(value):
    """as JSON would store it (tuples become lists), for comparing"""
    return json.loads(json.dumps(value))


class BadFiles(unittest.TestCase):
    def test_empty_map_has_no_objects(self):
        self.assertEqual(osu.read_osu("")["objs"], [])


@unittest.skipUnless(DATA, "OOPS_TEST_DATA is not set; private test data not available")
class RealFiles(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(os.path.join(DATA, "expected-files.json"), encoding="utf-8") as f:
            cls.expected = json.load(f)
        with open(os.path.join(DATA, "picks.json"), encoding="utf-8") as f:
            cls.picks = json.load(f)

    def _bytes(self, rel):
        with open(os.path.join(DATA, rel), "rb") as f:
            return f.read()

    def test_replays_match(self):
        self.assertTrue(self.expected["replays"])
        for rel, want in self.expected["replays"].items():
            r = osr.read_osr(self._bytes(rel))
            got = dict(player=r["player"], mode=r["mode"], mods=r["mods"], n300=r["n300"],
                       n100=r["n100"], n50=r["n50"], miss=r["miss"], version=r["version"],
                       extra=r["extra"], client=osr.client_kind(r),
                       mod_settings=osr.mods(r), frames=osr.frames(r))
            self.assertEqual(plain(got), want, rel)

    def test_maps_match(self):
        self.assertTrue(self.expected["maps"])
        replay_of = {p["map_file"]: p["replay_file"] for p in self.picks}
        for rel, want in self.expected["maps"].items():
            m = osu.read_osu(osu.decode_osu(self._bytes(rel)))
            mods = osr.mods(osr.read_osr(self._bytes(replay_of[rel])))
            got = dict(parsed=m, with_mods=list(osu.apply_mods(m, mods)))
            self.assertEqual(plain(got), want, rel)

    def test_replay_names_its_map(self):
        import hashlib
        for p in self.picks:
            path = os.path.join(DATA, p["map_file"])
            if not os.path.isfile(path):
                continue
            r = osr.read_osr(self._bytes(p["replay_file"]))
            self.assertEqual(r["beatmap_md5"], hashlib.md5(self._bytes(p["map_file"])).hexdigest())

    def test_reader_says_which_plays_can_be_scored(self):
        data = LazerData(os.path.join(DATA, "client.realm"))
        by_replay = {}
        for user in {p["user_id"] for p in self.picks}:
            for s in data.scores(user, osu_folder=DATA):
                by_replay[s["replay_hash"]] = s
        for p in self.picks:
            s = by_replay[p["replay_hash"]]
            self.assertTrue(s["replay_exists"], p["label"])
            self.assertEqual(s["scoreable"], p["label"] != "not linked to a map", p["label"])


if __name__ == "__main__":
    unittest.main()
