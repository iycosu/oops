"""What oO!ps needs from a player's osu!lazer data: who has scores in the
database, which scores have a saved replay, and where each replay and beatmap
file sits in lazer's file store.

Everything here only reads. Nothing is written to the osu! folder.
"""

import os
import shutil
import time

from .realm import RealmFile, Table

OSU_RULESET = "osu"  # osu!standard only
_EARLIEST = 1_000_000_000  # dates before 2001 are treated as broken


def store_path(file_hash):
    """Where lazer keeps a file with this hash, relative to the osu! folder."""
    return "files/%s/%s/%s" % (file_hash[0], file_hash[:2], file_hash)


def snapshot(osu_folder, dest_folder):
    """Copy client.realm out of the osu! folder and return the copy's path.

    The reader works on the copy so that it never holds lazer's live database
    open. Only this one file is read from the osu! folder, and nothing there
    is changed.
    """
    src = os.path.join(osu_folder, "client.realm")
    os.makedirs(dest_folder, exist_ok=True)
    dest = os.path.join(dest_folder, "client.realm.copy")
    shutil.copyfile(src, dest)
    return dest


# The tables and columns the reader depends on. If an osu!lazer update renames
# or removes one, check_layout() says so plainly instead of the reader failing
# somewhere obscure or returning wrong data.
EXPECTED_LAYOUT = {
    "Score": ["User", "Ruleset", "Files", "Date", "OnlineID", "Rank", "Accuracy",
              "MaxCombo", "Mods", "Statistics", "BeatmapHash", "BeatmapInfo"],
    "RealmUser": ["OnlineID"],
    "Ruleset": ["ShortName"],
    "RealmNamedFileUsage": ["Filename", "File"],
    "File": ["Hash"],
    "Beatmap": ["OnlineID", "DifficultyName", "Hash", "MD5Hash", "BPM", "Length",
                "Metadata", "Difficulty"],
    "BeatmapMetadata": ["Artist", "Title"],
    "BeatmapDifficulty": ["ApproachRate", "CircleSize", "OverallDifficulty"],
}


class LayoutError(Exception):
    """The database doesn't have the tables or columns the reader expects."""


class LazerData:
    def __init__(self, realm_copy_path, check=True):
        self.rf = RealmFile.open(realm_copy_path)
        self._t = {}
        if check:
            self.check_layout()

    def check_layout(self):
        """Raise LayoutError naming anything the reader needs that is missing."""
        names = set(self.rf.table_names())
        missing = []
        for table, cols in EXPECTED_LAYOUT.items():
            if "class_" + table not in names:
                missing.append("table " + table)
                continue
            have = self._table(table).cols
            missing += ["%s.%s" % (table, c) for c in cols if c not in have]
        if missing:
            raise LayoutError(
                "This osu!lazer database has a layout the reader doesn't know "
                "(missing: %s). osu!lazer may have been updated; oO!ps needs "
                "an update before it can read this database." % ", ".join(missing))

    def _table(self, name):
        if name not in self._t:
            self._t[name] = Table(self.rf, "class_" + name)
        return self._t[name]

    def _replay_hash(self, files_ref):
        """hash of the .osr file among a score's files, or None"""
        if not files_ref:
            return None
        usage = self._table("RealmNamedFileUsage")
        files = self._table("File")
        found = None
        for key in self.rf.link_list(files_ref):
            row = usage.row(key)
            if row is None:
                continue
            a, i = row
            name = usage.get(a, i, "Filename", "str")
            if not name or not name.lower().endswith(".osr"):
                continue
            frow = files.linked(usage.get(a, i, "File"))
            if frow is not None:
                found = files.get(frow[0], frow[1], "Hash", "str")
        return found

    def _is_osu(self, ruleset_link):
        rs = self._table("Ruleset")
        row = rs.linked(ruleset_link)
        return row is not None and rs.get(row[0], row[1], "ShortName", "str") == OSU_RULESET

    def users(self):
        """Every player with osu!standard scores in the database.

        A lazer database also holds other players' scores (imported replays),
        so the app asks the player which user is theirs. The list is sorted
        with the most saved replays first, which is nearly always the owner.
        """
        users = self._table("RealmUser")
        scores = self._table("Score")
        out = {}
        for _, a, i in scores:
            if not self._is_osu(scores.get(a, i, "Ruleset")):
                continue
            urow = users.linked(scores.get(a, i, "User"))
            if urow is None:
                continue
            uid = users.get(urow[0], urow[1], "OnlineID")
            u = out.get(uid)
            if u is None:
                name = users.get(urow[0], urow[1], "Username", "str") if users.has("Username") else None
                u = out[uid] = dict(user_id=uid, username=name, scores=0, with_replay=0)
            u["scores"] += 1
            if self._replay_hash(scores.get(a, i, "Files")):
                u["with_replay"] += 1
        return sorted(out.values(), key=lambda u: (-u["with_replay"], -u["scores"]))

    def scores(self, user_id, osu_folder=None):
        """The user's osu!standard scores that have a saved replay, oldest first.

        With `osu_folder` (the osu! folder, or any folder holding a copy of its
        `files` tree), each score also says whether its replay and beatmap
        files are really there: `replay_exists`, `map_exists`, and `scoreable`
        (both exist). A play whose beatmap was deleted or updated since has a
        replay but no beatmap file, and can't be scored.
        """
        users = self._table("RealmUser")
        scores = self._table("Score")
        maps = self._table("Beatmap")
        meta = self._table("BeatmapMetadata")
        diff = self._table("BeatmapDifficulty")
        latest = time.time() + 86400
        out = []
        for _, a, i in scores:
            urow = users.linked(scores.get(a, i, "User"))
            if urow is None or users.get(urow[0], urow[1], "OnlineID") != user_id:
                continue
            if not self._is_osu(scores.get(a, i, "Ruleset")):
                continue
            replay = self._replay_hash(scores.get(a, i, "Files"))
            date = scores.get(a, i, "Date", "ts")
            if not replay or not (_EARLIEST < date < latest):
                continue
            d = dict(
                online_id=scores.get(a, i, "OnlineID"),
                date=date,
                rank=scores.get(a, i, "Rank"),
                accuracy=scores.get(a, i, "Accuracy", "dbl"),
                max_combo=scores.get(a, i, "MaxCombo"),
                mods=scores.get(a, i, "Mods", "str"),
                statistics=scores.get(a, i, "Statistics", "str"),
                replay_hash=replay,
                replay_file=store_path(replay),
                # the beatmap file's hash as the score recorded it; used when the
                # score is no longer linked to a beatmap in the database
                map_hash=scores.get(a, i, "BeatmapHash", "str") or None,
                beatmap_in_database=False,
            )
            d["map_file"] = store_path(d["map_hash"]) if d["map_hash"] else None
            mrow = maps.linked(scores.get(a, i, "BeatmapInfo"))
            if mrow is not None:
                ma, mi = mrow
                h = maps.get(ma, mi, "Hash", "str") or d["map_hash"]
                d.update(
                    beatmap_in_database=True,
                    beatmap_id=maps.get(ma, mi, "OnlineID"),
                    difficulty_name=maps.get(ma, mi, "DifficultyName", "str"),
                    map_hash=h,
                    map_file=store_path(h) if h else None,
                    map_md5=maps.get(ma, mi, "MD5Hash", "str"),
                    bpm=maps.get(ma, mi, "BPM", "dbl"),
                    length_ms=maps.get(ma, mi, "Length", "dbl"),
                )
                row = meta.linked(maps.get(ma, mi, "Metadata"))
                if row is not None:
                    d.update(artist=meta.get(row[0], row[1], "Artist", "str"),
                             title=meta.get(row[0], row[1], "Title", "str"))
                row = diff.linked(maps.get(ma, mi, "Difficulty"))
                if row is not None:
                    d.update(ar=diff.get(row[0], row[1], "ApproachRate", "dbl"),
                             cs=diff.get(row[0], row[1], "CircleSize", "dbl"),
                             od=diff.get(row[0], row[1], "OverallDifficulty", "dbl"))
            if osu_folder is not None:
                d["replay_exists"] = os.path.isfile(os.path.join(osu_folder, d["replay_file"]))
                d["map_exists"] = bool(d["map_file"]) and os.path.isfile(
                    os.path.join(osu_folder, d["map_file"]))
                d["scoreable"] = d["replay_exists"] and d["map_exists"]
            out.append(d)
        out.sort(key=lambda d: d["date"])
        return out
