"""core/expect.py - oO!ps scoring core, part 2d: the marks each board expects a player of each level to lose on one map (the standing reading: expected carry-over).

    expected_marks(read, sliders, rulers_release, boards_release, play=None) -> {'levels': [45], 'boards': {name: [45 expected marks]}, 'claimed': {...}}

read = rulers.read_map(...), sliders = rulers.read_sliders(...). For every level on the grid each note is read with the carry-over a player of that level would bring to it:
the timing of the notes before as the timing ruler expects it at that level, the misses before as the kind rulers themselves expect them (three passes). Nothing of a play
is used unless play is given: play = {'missed': [...], 'kind': n x 5 shares of the kind each miss is sorted into, 'timed': [...]} reproduces the old chain, where the claim
on a missed note is scaled by the kind of the miss; without it the table depends on the map and mods only (the form the app caches). Needs numpy. b13_xc.py's arithmetic."""
import math
import numpy as np
EXPECT_FORMAT_VERSION = 1
def _sig(x): return 1.0 / (1.0 + np.exp(-x))
_erf1 = np.frompyfunc(math.erf, 1, 1)
def _erf(a): return _erf1(a).astype(float)   # math.erf on every element (same values as before; numpy has no erf of its own)
def _ndtr(x): return 0.5 * (1.0 + _erf(np.asarray(x, float) / math.sqrt(2.0)))
def _stepc(s, mu, w3, w1, w5, MIX):
    def Pw(w): return sum(p_ * (_ndtr((w - mu) / (sg * s)) - _ndtr((-w - mu) / (sg * s))) for p_, sg in MIX)
    return (Pw(w3) * 2 / 3 + Pw(w1) / 6 + Pw(w5) / 6) / (Pw(w5) + 1e-300)
def speed_factor(r10, first, C):
    """Speed's claim on a note x D(b): b = the fastest rate the note holds over a run of 3 notes that includes its own gap; what it holds over 300 BPM comes in by run length (a third at 3 notes, full at 6)"""
    bpm = 10 * np.asarray(r10, float); g_ = np.where(bpm > 0, 15000.0 / np.maximum(bpm, 1e-9), np.inf); g_[first] = np.inf; WL = C['wall_bpm']; a = C['a']; piv = C['pivot_bpm']; n_ = len(g_); sw = np.lib.stride_tricks.sliding_window_view
    def held(r): gp = np.r_[g_, np.full(r, np.inf)]; M = sw(gp[1:], r - 1).max(1)[:n_]; Mp = np.r_[np.full(r - 1, np.inf), M]; return 15000.0 / sw(Mp, r - 1).min(1)[:n_]
    def facf(b): bb_ = np.clip(b, 0, WL - 1.0); return (bb_ / piv) ** 2 * ((1 + bb_ / (a * WL)) / (1 + piv / (a * WL))) * ((WL - piv) / (WL - bb_))
    b3 = held(3); fl = np.minimum(b3, C['ramp_over_bpm']); return facf(b3) / 3 + 2 * (facf(np.maximum(held(4), fl)) + facf(np.maximum(held(5), fl)) + facf(np.maximum(held(6), fl))) / 9, b3
def expected_marks(read, sliders, rel, B, t_real_ms, ez=False, play=None):
    KINDS = rel['kinds']; SK = B['skill_boards']; KSET = B['kinds_of_board']; AN = B['anchors']; KAP = B['timing_line']['kappa']; A0T = B['timing_line']['intercept']; KP = B['knee_fast_position']; KN = rel['knee']; MIX = B['timing_mix']; g = B['level_grid']; G = np.arange(g['low'], g['high'] + 0.01, g['step'])
    n = len(read['note_idx']); MCO = rel['miss_carry_over']; MM = np.array([m['mean'] for m in MCO]); MS = np.array([m['sd'] for m in MCO]); WC = np.array([np.array(rel['miss'][k]['w'])[-11:] for k in KINDS]); R2PI = math.sqrt(2 / math.pi); t_ms = np.asarray(t_real_ms, float)
    st = np.zeros(n, bool); st[0] = True; fresh = st | np.r_[True, (t_ms[1:] - t_ms[:-1]) > 2000]; ix = np.arange(n); s0 = np.zeros(n, int)
    y = np.asarray(play['missed'], bool) if play else np.zeros(n, bool); kind = np.asarray(play['kind'], float) if play else None; TM = np.asarray(play['timed'], bool) if play else np.ones(n, bool)
    od = read['od'].astype(float); w3 = 80 - 6 * od; w1 = 140 - 8 * od; w5 = 200 - 10 * od; c65 = 0.65 * w3; ETA = np.stack([read['eta'][k].astype(float) + AN[k] for k in KINDS], 1); s_ = read['snc'].astype(float) + AN['timing']; U_, R_, T_, CF_, CD_ = (read[c].astype(float) for c in ('u', 'r10', 'tap', 'cf', 'cd'))
    slow = CD_ * KN['s2'] * np.logaddexp(0, (KN['QA'] - R_) / KN['s2']) * T_; CM = read['claim_miss'].astype(float); CT = read['claim_timing'].astype(float); floor = B['claim_floor']; BW = {}
    for j, name in enumerate(SK):
        ks = [KINDS.index(k) for k in KSET[name]]; use = (CM[:, j] > floor) | (CT[:, j] > floor); u = (np.where(y, kind[:, ks].sum(1), 1.0) if play else 1.0) * use; BW[name] = (ks, u * CM[:, j], u * CT[:, j])
    fac, b3 = speed_factor(R_, st, B['speed_claim']); jS = SK.index('Speed'); ksS = [KINDS.index(k) for k in KSET['Speed']]; wmS = CM[:, jS] * fac; wtS = CT[:, jS] * fac; uS = (np.where(y, kind[:, ksS].sum(1), 1.0) if play else 1.0) * ((wmS > floor) | (wtS > floor)); BW['Speed'] = (ksS, uS * wmS, uS * wtS)
    def band(cs, lo, hi): a_ = np.maximum(s0, ix - hi) if hi else s0; b_ = np.maximum(s0, ix - lo + 1); return cs[b_] - cs[a_], b_ - a_
    OUT = {name: np.zeros(len(G)) for name in ['General'] + SK}
    for gi, v in enumerate(G):
        sp = s_ + CF_ * KN['s'] * np.logaddexp(0, (U_ - np.clip(KP['mean'] + KP['slope'] * v, KP['low'], KP['high'])) / KN['s']) + slow; sd = np.exp(sp - A0T - KAP * v); P = _sig(ETA - v)
        Zc = 0.0; M1 = 0.0; H1 = 0.0
        for p_, g_ in MIX: s2 = g_ * sd; ew = np.exp(-0.5 * (w5 / s2) ** 2); Zc = Zc + p_ * (2 * _ndtr(w5 / s2) - 1); M1 = M1 + p_ * s2 * R2PI * (1 - ew); H1 = H1 + p_ * (s2 * R2PI * (np.exp(-0.5 * (c65 / s2) ** 2) - ew) - c65 * 2 * (_ndtr(w5 / s2) - _ndtr(c65 / s2)))
        Ea = M1 / (Zc + 1e-300) / w3; Eh = np.maximum(H1, 0) / (Zc + 1e-300) / w3; pa = np.zeros(n)
        for _ in range(3):
            hit = TM * (1 - pa); cA = np.r_[0.0, np.cumsum(hit * Ea)]; cH = np.r_[0.0, np.cumsum(hit)]; cP = np.r_[0.0, np.cumsum(pa)]
            t1 = np.r_[0.0, (hit * Ea)[:-1]]; th1 = np.r_[0.0, (hit * Eh)[:-1]]; t1[fresh] = 0; th1[fresh] = 0; X = np.zeros((n, 5)); X[:, 0] = (t1 - MM[6]) / MS[6]; X[:, 1] = (th1 - MM[7]) / MS[7]
            for c_, (lo, hi, wipe) in enumerate(((2, 4, True), (5, 16, True), (17, 50, False))):
                if c_ < 2: a_ = np.maximum(s0, ix - hi); b_ = np.maximum(s0, ix - lo + 1)
                else: a_ = np.maximum(s0, ix - 50); b_ = np.maximum(s0, ix - 16)
                num = cA[b_] - cA[a_]; den = cH[b_] - cH[a_]; ok = den > 1e-6
                if wipe: ok &= ~fresh
                X[:, 2 + c_] = np.where(ok, (num / np.maximum(den, 1e-6) - MM[8 + c_]) / MS[8 + c_], 0.0)
            m1 = np.r_[0.0, pa[:-1]]; m1[fresh] = 0; Mx = np.zeros((n, 5))
            for c_, (lo, hi, wipe) in enumerate(((2, 4, True), (5, 16, True), (17, 50, False), (51, 200, False), (201, 0, False))):
                num, cnt = band(cP, lo, hi); x = np.where(cnt > 0, num / np.maximum(cnt, 1), 0.0) if not wipe else num / (hi - lo + 1)
                if wipe: x[fresh] = 0
                Mx[:, c_] = x / MS[1 + c_]
            E2 = ETA - v + X @ WC[:, 6:].T + Mx @ WC[:, 1:6].T; P = (1 - m1)[:, None] * _sig(E2) + m1[:, None] * _sig(E2 + WC[:, 0] / MS[0]); pa = 1 - np.prod(1 - P, 1)
        anyp = 1 - np.prod(1 - P, 1); stp = _stepc(sd, 0.0, w3, w1, w5, MIX); OUT['General'][gi] = float((1 - (1 - anyp) * stp).sum())
        for name, (ks, wm, wt) in BW.items(): p = np.clip(P[:, ks].sum(1), 0, 0.999); OUT[name][gi] = float((wm * p + wt * (1 - (1 - p) * stp)).sum())
    SL = B['slider_lines']; MK = B['slider_marks']; se = np.zeros(len(G))
    if len(sliders['note_idx']):
        for gi, v in enumerate(G): se[gi] = float((MK['tail'] * _sig(sliders['tail_eta'] + SL['tails']['mean'] + SL['tails']['slope'] * v) + MK['tick'] * sliders['ticks'] * _sig(sliders['tick_eta'] + SL['ticks']['mean'] + SL['ticks']['slope'] * v)).sum())
    OUT['General'] = OUT['General'] + se; OUT['Slider tech'] = se
    return dict(format_version=EXPECT_FORMAT_VERSION, levels=[float(x) for x in G], boards={k: v for k, v in OUT.items()}, speed_bpm_held=b3, speed_factor=fac, sliders=len(sliders['note_idx']))
def value_from_table(expected, lost, f, B):
    """the level, in points, at which a player is as likely as not to lose more than `lost` marks, every mark counted as f of a piece (f = the board's evidence fraction):
    gammaincc(f x lost + 1, f x expected(level)) = 0.5, read off the table (log-straight between grid levels). Before the 1% per miss rule."""
    g = B['level_grid']; G = np.arange(g['low'], g['high'] + 0.01, g['step']); x = _gammainccinv_half(f * lost + 1) / f; lw = np.log(np.maximum(np.asarray(expected, float), 1e-12)); t = math.log(max(x, 1e-12)); j = int(np.clip((lw > t).sum(), 1, len(G) - 1))
    fr = float(np.clip((lw[j - 1] - t) / max(lw[j - 1] - lw[j], 1e-12), -1, 2)); return B['points']['per_level'] * ((G[j - 1] + fr * (G[j] - G[j - 1])) - B['points']['reference_level'])
def _gammainccinv_half(a):
    """x with Q(a, x) = 0.5 (the median of a gamma variable of shape a), by bisection on the regularized upper incomplete gamma function; a few lines instead of scipy"""
    lo, hi = 0.0, max(4.0, 3.0 * a)
    for _ in range(80):
        mid = (lo + hi) / 2
        if _gammaincc(a, mid) > 0.5: lo = mid
        else: hi = mid
    return (lo + hi) / 2
def _gammaincc(a, x):
    if x <= 0: return 1.0
    if x < a + 1:   # series for P, then Q = 1 - P
        ap = a; s = 1.0 / a; d = s
        for _ in range(500):
            ap += 1; d *= x / ap; s += d
            if abs(d) < abs(s) * 1e-15: break
        return 1.0 - s * math.exp(-x + a * math.log(x) - math.lgamma(a))
    b = x + 1 - a; c = 1e300; d = 1.0 / b; h = d   # continued fraction for Q
    for i in range(1, 500):
        an = -i * (i - a); b += 2; d = an * d + b; d = 1e-300 if abs(d) < 1e-300 else d; c = b + an / c; c = 1e-300 if abs(c) < 1e-300 else c; d = 1.0 / d; de = d * c; h *= de
        if abs(de - 1) < 1e-15: break
    return math.exp(-x + a * math.log(x) - math.lgamma(a)) * h
def map_levels(result, B):
    """a map's level on each board (decided by iyc 2026-11-29): the level at which a full combo with perfect timing is a coin flip, which is the value such a play gets"""
    return {b: value_from_table(result['boards'][b], 0.0, B['evidence_fraction'][b], B) for b in result['boards'] if float(np.max(result['boards'][b])) > 0}
