"""Checks the lazer reader against a real database copy.

The database and the expected results are private test data. They are kept
outside this repository, and this test finds them through the OOPS_TEST_DATA
environment variable (a folder holding `client.realm` and
`expected-scores.json`). Without it, the test is skipped.

    OOPS_TEST_DATA=<folder> python -m unittest discover tests

`tests/make_expected.py` writes the expected file.
"""

import json
import os
import unittest

from lazer_reader import LayoutError, LazerData
from lazer_reader.realm import RealmFile

from make_expected import summarise

DATA = os.environ.get("OOPS_TEST_DATA")


class NotADatabase(unittest.TestCase):
    def test_refuses_other_files(self):
        with self.assertRaises(ValueError):
            RealmFile(b"this is not a realm file, just some text" * 4)


@unittest.skipUnless(DATA, "OOPS_TEST_DATA is not set; private test data not available")
class RealDatabase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(os.path.join(DATA, "expected-scores.json"), encoding="utf-8") as f:
            cls.expected = json.load(f)
        cls.data = LazerData(os.path.join(DATA, "client.realm"))

    def test_layout_is_known(self):
        self.data.check_layout()  # raises LayoutError if anything is missing

    def test_owner_is_listed_first(self):
        self.assertEqual(self.data.users()[0]["user_id"], self.expected["user_id"])

    def test_scores_match(self):
        got = summarise(self.data.scores(self.expected["user_id"]))
        want = self.expected["scores"]
        self.assertEqual(len(got), len(want))
        for g, w in zip(got, want):
            self.assertEqual(g, w)

    def test_missing_column_is_reported(self):
        table = self.data._table("Score")
        saved = table.cols.pop("Accuracy")
        try:
            with self.assertRaises(LayoutError):
                self.data.check_layout()
        finally:
            table.cols["Accuracy"] = saved


if __name__ == "__main__":
    unittest.main()
