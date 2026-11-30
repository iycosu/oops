"""Strain: how much a play asked of the tapping hand and the aiming hand, second by second.

This is the app's own measure, not part of the model. It is NOT medical advice and it measures no injury
risk: it is only a way to estimate how much was played that is better than counting plays.

What is stored per play is the raw demand in each real second (after DT or HT), from the replay itself:
  tap     key presses per second (both keys), over a rolling 2-second window
  finger  the same for the busier of the two keys
  aim     cursor travel in osu! pixels per second, over a rolling 2-second window
How much that is against the player's own limits (the strain) is worked out by the screens, so a limit can
change without the plays being read again.
"""
import math

import inspect_play
import osr

VERSION = "1"
WINDOW = 2  # seconds
JUMP_PX = 700.0  # a cursor step longer than this between two frames is a jump of the tablet or a replay fault, not a move


def play_load(osr_bytes, osu_bytes, release):
    import oops

    trace = oops.cursor_trace(osr_bytes, osu_bytes, release)
    if not trace.get("traced"):
        return {"ok": False, "why": str(trace.get("error") or "the replay could not be read")[:160]}
    rate = float(trace.get("rate") or 1.0)
    t, x, y = trace["t_real_ms"], trace["x"], trace["y"]
    if len(t) < 2:
        return {"ok": False, "why": "no cursor frames"}
    start = max(0.0, float(t[0]))
    n = int(math.ceil((float(t[-1]) - start) / 1000.0)) + 1
    if n <= 0 or n > 3600:
        return {"ok": False, "why": "an unusable length"}
    taps = [[0] * n, [0] * n]
    dist = [0.0] * n
    for t_map, _, _, key, _ in inspect_play._presses(osr.frames(osr.read_osr(osr_bytes))):
        s = int((t_map / rate - start) // 1000)
        if 0 <= s < n and key in (1, 2):
            taps[key - 1][s] += 1
    for i in range(1, len(t)):
        s = int((float(t[i]) - start) // 1000)
        if not 0 <= s < n:
            continue
        d = math.hypot(x[i] - x[i - 1], y[i] - y[i - 1])
        if d <= JUMP_PX:
            dist[s] += d
    def rolling(values):
        return [sum(values[max(0, s - WINDOW + 1):s + 1]) / WINDOW for s in range(n)]
    k1, k2 = rolling(taps[0]), rolling(taps[1])
    return {
        "ok": True,
        "v": VERSION,
        "tap": [round(a + b, 1) for a, b in zip(k1, k2)],
        "finger": [round(max(a, b), 1) for a, b in zip(k1, k2)],
        "aim": [int(round(v)) for v in rolling(dist)],
    }
