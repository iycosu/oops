"""Try the reader from a command line.

    python -m lazer_reader users  <copy of client.realm>
    python -m lazer_reader scores <copy of client.realm> <user id>

Give it a copy of client.realm, not the file inside the osu! folder.
"""

import datetime
import sys

from .reader import LazerData


def main(argv):
    if len(argv) < 3 or argv[1] not in ("users", "scores"):
        print(__doc__)
        return 2
    data = LazerData(argv[2])
    if argv[1] == "users":
        for u in data.users():
            print("%12s  %-24s  %6d scores, %6d with a replay"
                  % (u["user_id"], u["username"] or "", u["scores"], u["with_replay"]))
        return 0
    if len(argv) < 4:
        print(__doc__)
        return 2
    scores = data.scores(int(argv[3]))
    linked = sum(1 for s in scores if s["beatmap_in_database"])
    print("%d scores with a replay; %d of them are linked to a beatmap in the database" % (len(scores), linked))
    for s in scores[-10:]:
        when = datetime.datetime.fromtimestamp(s["date"], datetime.timezone.utc).strftime("%Y-%m-%d %H:%M")
        print("%s  %s - %s [%s]  %.2f%%" % (when, s.get("artist"), s.get("title"),
                                             s.get("difficulty_name"), 100 * s["accuracy"]))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
