"""Read-only parser for the Realm database file osu!lazer keeps (client.realm).

It reads the file's bytes directly and never opens the file for writing, so it
cannot change the database. It understands only as much of the Realm file
format as is needed to walk lazer's tables.

Always give it a COPY of client.realm, not the live file inside the osu!
folder: lazer may be writing to the live file while it is read.
"""

import struct


class RealmFile:
    def __init__(self, data):
        if len(data) < 24 or data[16:20] != b"T-DB":
            raise ValueError("not a Realm file")
        self.b = data
        r0, r1 = struct.unpack_from("<QQ", data, 0)
        top = r1 if data[23] & 1 else r0
        if top == 0xFFFFFFFFFFFFFFFF:
            top = struct.unpack_from("<Q", data, len(data) - 16)[0]
        self.top = top

    @classmethod
    def open(cls, path):
        with open(path, "rb") as f:  # read-only, binary
            return cls(f.read())

    # ---- arrays -------------------------------------------------------------

    def hdr(self, ref):
        h = self.b[ref:ref + 8]
        if h[:4] != b"AAAA":
            raise ValueError("bad array header at %d" % ref)
        f = h[4]
        return dict(
            inner=bool(f & 0x80), refs=bool(f & 0x40), ctx=bool(f & 0x20),
            wtype=(f >> 3) & 3, width=(1 << (f & 7)) >> 1,
            size=(h[5] << 16) | (h[6] << 8) | h[7],
        )

    def ints(self, ref):
        h = self.hdr(ref)
        w, n = h["width"], h["size"]
        if h["wtype"] != 0:
            raise ValueError("not an integer array at %d" % ref)
        if w == 0:
            return [0] * n
        if w >= 8:
            fmt = {8: "b", 16: "h", 32: "i", 64: "q"}[w]
            return list(struct.unpack_from("<%d%s" % (n, fmt), self.b, ref + 8))
        d = self.b
        base = ref + 8
        mask = (1 << w) - 1
        out = []
        for i in range(n):
            bit = i * w
            out.append((d[base + bit // 8] >> (bit % 8)) & mask)
        return out

    def uints(self, ref):
        w = self.hdr(ref)["width"]
        return [v & ((1 << w) - 1) if v < 0 and w < 64 else v for v in self.ints(ref)]

    def doubles(self, ref):
        h = self.hdr(ref)
        if h["wtype"] != 1:
            raise ValueError("not a float array at %d" % ref)
        fmt = {4: "f", 8: "d"}[h["width"]]
        return list(struct.unpack_from("<%d%s" % (h["size"], fmt), self.b, ref + 8))

    def blob(self, ref):
        h = self.hdr(ref)
        return self.b[ref + 8:ref + 8 + h["size"]]

    def short_strings(self, ref):
        h = self.hdr(ref)
        w, n = h["width"], h["size"]
        if w == 0:
            return [""] * n
        d = self.b[ref + 8:ref + 8 + w * n]
        out = []
        for i in range(n):
            e = d[i * w:(i + 1) * w]
            pad = e[w - 1]
            out.append(None if pad == w else e[:w - 1 - pad].decode("utf-8", "replace"))
        return out

    def strings(self, ref):
        h = self.hdr(ref)
        if not h["refs"]:
            return self.short_strings(ref)
        a = self.ints(ref)
        if h["ctx"]:  # big blobs: one blob per string, with a trailing 0
            return [None if r == 0 else self.blob(r)[:-1].decode("utf-8", "replace") for r in a]
        # long strings: [offsets, blob, nulls?]
        offs = self.ints(a[0])
        bl = self.blob(a[1])
        nulls = self.ints(a[2]) if len(a) > 2 and a[2] else None
        out = []
        prev = 0
        for i, o in enumerate(offs):
            s = bl[prev:o]
            prev = o
            out.append(None if (nulls and nulls[i]) else s[:-1].decode("utf-8", "replace"))
        return out

    # ---- tables -------------------------------------------------------------

    def table_names(self):
        t = self.ints(self.top)
        return self.short_strings(t[0])

    def table(self, name):
        """-> (table array, {column name: column index})"""
        t = self.ints(self.top)
        names = self.short_strings(t[0])
        if name not in names:
            raise KeyError("no table %r in this file" % name)
        tt = self.ints(self.ints(t[1])[names.index(name)])
        spec = self.ints(tt[0])
        cols = dict(zip(self.short_strings(spec[1]), self.ints(spec[5])))
        return tt, {n: (k & 0xFFFF) for n, k in cols.items()}

    def rows(self, tree_ref, base=0):
        """yield (object key, cluster array, index in cluster) for every row"""
        h = self.hdr(tree_ref)
        a = self.ints(tree_ref)
        if h["inner"]:
            kref = a[0]
            kids = a[3:]
            depth = a[1] >> 1
            if kref and kref % 2 == 0:
                offs = self.uints(kref)
            else:
                offs = [i << (8 * depth) for i in range(len(kids))]
            for o, r in zip(offs, kids):
                yield from self.rows(r, base + o)
            return
        k = a[0]
        keys = list(range(k >> 1)) if k % 2 == 1 else self.uints(k)
        for i, kk in enumerate(keys):
            yield base + kk, a, i

    def link_list(self, ref):
        """the object keys held in a list-of-links column value"""
        h = self.hdr(ref)
        a = self.ints(ref)
        if h["inner"]:
            out = []
            for r in a[1:]:
                if r and r % 2 == 0:
                    out += self.link_list(r)
            return out
        return a


class Table:
    """One table of a RealmFile, with column values read on demand."""

    def __init__(self, rf, name):
        self.rf = rf
        self.name = name
        self.tt, self.cols = rf.table(name)
        self._cache = {}
        self._index = None

    def __iter__(self):
        return self.rf.rows(self.tt[2])

    def row(self, key):
        """(cluster array, index) for an object key, or None"""
        if self._index is None:
            self._index = {k: (a, i) for k, a, i in self}
        return self._index.get(key)

    def linked(self, link_value):
        """follow a link column value (0 = no link)"""
        if not link_value:
            return None
        return self.row(link_value - 1)

    def has(self, col):
        return col in self.cols

    def get(self, a, i, col, kind="int"):
        """value of column `col` for the row at (a, i).

        kind: int, str, dbl, or ts (a timestamp, returned as seconds).
        """
        ref = a[self.cols[col] + 1]
        key = (ref, kind)
        if key not in self._cache:
            rf = self.rf
            if kind == "str":
                v = rf.strings(ref)
            elif kind == "dbl":
                v = rf.doubles(ref)
            elif kind == "ts":
                # Timestamp columns are [seconds, nanoseconds]. The seconds array
                # is nullable and its slot 0 holds the null marker, so row i is
                # at index i + 1.
                v = rf.ints(rf.ints(ref)[0])[1:]
            else:
                v = rf.ints(ref)
            self._cache[key] = v
        return self._cache[key][i]
