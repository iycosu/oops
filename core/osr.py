"""Reads an osu! replay file (.osr).

Carried over from the project's earlier replay script, where it has been used
on several thousand replays from osu!lazer and osu!stable.
"""

import json
import lzma
import struct

# osu!stable's mod bits, for replays that carry no osu!lazer data block
LEGACY_MODS = (
    (1, "NF"), (2, "EZ"), (4, "TD"), (8, "HD"), (16, "HR"), (32, "SD"), (64, "DT"),
    (128, "RX"), (256, "HT"), (512, "NC"), (1024, "FL"), (2048, "AT"), (4096, "SO"),
    (8192, "AP"), (16384, "PF"), (1 << 22, "CN"), (1 << 23, "TP"), (1 << 29, "SV2"),
    (1 << 30, "MR"),
)

SEED_FRAME = -12345  # a frame with this time holds the replay's random seed, not input


def _uleb(b, i):
    r = s = 0
    while True:
        x = b[i]
        i += 1
        r |= (x & 0x7F) << s
        s += 7
        if not x & 0x80:
            return r, i


def _str(b, i):
    if b[i] == 0:
        return None, i + 1
    n, i = _uleb(b, i + 1)
    return b[i:i + n].decode("utf-8", "replace"), i + n


def read_osr(b):
    """-> dict with the replay's header, its frames (as text) and, for
    osu!lazer replays, the extra data block (`extra`, else None)."""
    mode = b[0]
    i = 1
    version, = struct.unpack_from("<i", b, i)
    i += 4
    beatmap_md5, i = _str(b, i)
    player, i = _str(b, i)
    _, i = _str(b, i)  # the replay's own hash
    n300, n100, n50, _, _, miss = struct.unpack_from("<6H", b, i)
    i += 12
    i += 4 + 2 + 1  # score, max combo, perfect flag
    mods, = struct.unpack_from("<i", b, i)
    i += 4
    _, i = _str(b, i)  # life bar graph
    i += 8  # timestamp
    ln, = struct.unpack_from("<i", b, i)
    i += 4
    frames = lzma.decompress(b[i:i + ln]).decode()
    i += ln
    i += 8  # online score id
    extra = None
    if i + 4 <= len(b):
        el, = struct.unpack_from("<i", b, i)
        try:
            extra = json.loads(lzma.decompress(b[i + 4:i + 4 + el]))
        except Exception:
            extra = None
    return dict(player=player, mode=mode, mods=mods, n300=n300, n100=n100, n50=n50,
                miss=miss, frames=frames, extra=extra, version=version,
                beatmap_md5=beatmap_md5)


def client_kind(replay):
    """Which client made the replay: 'stable', 'lazer-classic' (osu!lazer with
    the Classic mod, such as a stable score imported into lazer) or 'lazer'."""
    ex = replay.get("extra")
    if ex is None and (replay.get("version") or 0) < 30000000:
        return "stable"
    if any(m.get("acronym") == "CL" for m in (ex or {}).get("mods") or []):
        return "lazer-classic"
    return "lazer"


def mods(replay):
    """-> {mod acronym: its settings}, from the lazer data block when there is
    one, else from osu!stable's mod bits."""
    extra = replay.get("extra")
    m = {}
    if extra and extra.get("mods"):
        for x in extra["mods"]:
            m[x["acronym"]] = x.get("settings", {}) or {}
    else:
        legacy = replay.get("mods") or 0
        for bit, a in LEGACY_MODS:
            if legacy & bit:
                m[a] = {}
    return m


def frames(replay):
    """-> [(time in ms, x, y, keys)], with time counted from the replay's start.

    `keys` is the raw key state of the frame. Seed frames are left out.
    """
    out = []
    t = 0
    for fr in replay["frames"].split(","):
        if not fr:
            continue
        w, x, y, z = fr.split("|")
        w = int(float(w))
        if w == SEED_FRAME:
            continue
        t += w
        out.append((t, float(x), float(y), int(float(z))))
    return out
