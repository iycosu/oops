"""Write the expected results for tests/test_lazer_reader.py.

    python tests/make_expected.py <copy of client.realm> <user id> <out expected-scores.json>

Run it once on a database copy whose reader output has been checked by hand
or against another tool. The output holds a player's score list, so it is
private test data: keep it with the database copy, outside this repository.
"""

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

FIELDS = ["online_id", "date", "rank", "accuracy", "max_combo", "mods", "statistics",
          "replay_hash", "map_hash", "beatmap_in_database", "beatmap_id",
          "difficulty_name", "map_md5", "bpm", "length_ms", "artist", "title",
          "ar", "cs", "od"]


def summarise(scores):
    """the compared fields of each score, in the reader's order"""
    return [{k: s.get(k) for k in FIELDS} for s in scores]


def main(argv):
    if len(argv) != 4:
        print(__doc__)
        return 2
    from lazer_reader import LazerData
    user_id = int(argv[2])
    scores = LazerData(argv[1]).scores(user_id)
    with open(argv[3], "w", encoding="utf-8") as f:
        json.dump(dict(user_id=user_id, scores=summarise(scores)), f, ensure_ascii=False)
    print("wrote %d scores for user %d" % (len(scores), user_id))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
