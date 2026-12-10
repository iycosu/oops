"""core/expect.py - oO!ps scoring core, part 2d: the marks each board expects a player of each level to lose on one map (the standing reading: expected carry-over).

    expected_marks(read, sliders, rulers_release, boards_release, play=None) -> {'levels': [45], 'boards': {name: [45 expected marks]}, 'claimed': {...}}

read = rulers.read_map(...), sliders = rulers.read_sliders(...). For every level on the grid each note is read with the carry-over a player of that level would bring to it:
the timing of the notes before as the timing ruler expects it at that level, the misses before as the kind rulers themselves expect them (three passes). Nothing of a play
is used unless play is given: play = {'missed': [...], 'kind': n x 5 shares of the kind each miss is sorted into, 'timed': [...]} reproduces the old chain, where the claim
on a missed note is scaled by the kind of the miss; without it the table depends on the map and mods only (the form the app caches). Needs numpy. b13_xc.py's arithmetic."""
import math
import numpy as np
LIMIT_KEYS = {'stream limit': 'limit_stream', 'jump limit': 'limit_jump', 'burst limit': 'limit_burst'}   # as rulers.LIMIT_KEYS: the names a map entry's notes carry the three limits under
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
def timing_spread_reading(read, rel, B, v=0.0):
    """Per note, the log of the timing spread the timing ruler reads at level v, before the shared timing line is taken off (expected_marks: spread = exp(this - intercept -
    kappa x v)): the ruler's reading on its anchor, the knee and fit v15's limits at the place they have at that level. For the sizing of the shared timing line (fit-runner
    board_size.py); expected_marks itself counts the same thing in its own lines."""
    KP = B['knee_fast_position']; KN = rel['knee']; s_ = read['snc'].astype(float) + B['anchors']['timing']; U_, R_, T_, CF_, CD_ = (np.asarray(read[c]).astype(float) for c in ('u', 'r10', 'tap', 'cf', 'cd'))
    sp = s_ + CF_ * KN['s'] * np.logaddexp(0, (U_ - np.clip(KP['mean'] + KP['slope'] * v, KP['low'], KP['high'])) / KN['s']) + CD_ * KN['s2'] * np.logaddexp(0, (KN['QA'] - R_) / KN['s2']) * T_; LPOS = B.get('limit_positions') or {}; LSOFT = float((rel.get('limits') or {}).get('soft') or 0.75)
    for nm_, lc_ in (read.get('limits') or {}).items(): lp_ = LPOS[nm_]; sp = sp + np.asarray(lc_, float) * LSOFT * np.logaddexp(0, (R_ - np.clip(lp_['mean'] + lp_['slope'] * v, lp_['low'], lp_['high'])) / LSOFT)
    return sp
def expected_marks(read, sliders, rel, B, t_real_ms, ez=False, play=None, halves=False):
    KINDS = rel['kinds']; SK = B['skill_boards']; KSET = B['kinds_of_board']; AN = B['anchors']; KAP = B['timing_line']['kappa']; A0T = B['timing_line']['intercept']; KP = B['knee_fast_position']; KN = rel['knee']; MIX = B['timing_mix']; g = B['level_grid']; G = np.arange(g['low'], g['high'] + 0.01, g['step'])
    n = len(read['note_idx']); MCO = rel['miss_carry_over']; MM = np.array([m['mean'] for m in MCO]); MS = np.array([m['sd'] for m in MCO]); WC = np.array([np.array(rel['miss'][k]['w'])[-11:] for k in KINDS]); R2PI = math.sqrt(2 / math.pi); t_ms = np.asarray(t_real_ms, float)
    st = np.zeros(n, bool); st[0] = True; fresh = st | np.r_[True, (t_ms[1:] - t_ms[:-1]) > 2000]; ix = np.arange(n); s0 = np.zeros(n, int)
    y = np.asarray(play['missed'], bool) if play else np.zeros(n, bool); kind = np.asarray(play['kind'], float) if play else None; TM = np.asarray(play['timed'], bool) if play else np.ones(n, bool)
    od = read['od'].astype(float); w3 = 80 - 6 * od; w1 = 140 - 8 * od; w5 = 200 - 10 * od; c65 = 0.65 * w3; ETA = np.stack([read['eta'][k].astype(float) + AN[k] for k in KINDS], 1); s_ = read['snc'].astype(float) + AN['timing']; U_, R_, T_, CF_, CD_ = (read[c].astype(float) for c in ('u', 'r10', 'tap', 'cf', 'cd'))
    slow = CD_ * KN['s2'] * np.logaddexp(0, (KN['QA'] - R_) / KN['s2']) * T_; CM = read['claim_miss'].astype(float); CT = read['claim_timing'].astype(float); floor = B['claim_floor']; BW = {}
    ADD = B.get('claims_added') or {}   # a board that also takes another board's claims (fit v14, iyc 2026-12-02: Aim keeps the whole aim of a spaced move = Aim's claims + Spaced streams'); the other board is unchanged
    for name, others in ADD.items():
        j = SK.index(name); CM = CM.copy(); CT = CT.copy(); CM[:, j] = CM[:, j] + sum(read['claim_miss'].astype(float)[:, SK.index(o)] for o in others); CT[:, j] = CT[:, j] + sum(read['claim_timing'].astype(float)[:, SK.index(o)] for o in others)
    for j, name in enumerate(SK):
        ks = [KINDS.index(k) for k in KSET[name]]; use = (CM[:, j] > floor) | (CT[:, j] > floor); u = (np.where(y, kind[:, ks].sum(1), 1.0) if play else 1.0) * use; BW[name] = (ks, u * CM[:, j], u * CT[:, j])
    fac, b3 = speed_factor(R_, st, B['speed_claim']); jS = SK.index('Speed'); ksS = [KINDS.index(k) for k in KSET['Speed']]; wmS = CM[:, jS] * fac; wtS = CT[:, jS] * fac; uS = (np.where(y, kind[:, ksS].sum(1), 1.0) if play else 1.0) * ((wmS > floor) | (wtS > floor)); BW['Speed'] = (ksS, uS * wmS, uS * wtS)
    SCL = np.stack([np.asarray(read['state_clean'][k], float) for k in KINDS], 1) if read.get('state_clean') else None; SRC = np.stack([np.asarray(read['state_recent'][k], float) for k in KINDS], 1) if SCL is not None else None
    def band(cs, lo, hi): a_ = np.maximum(s0, ix - hi) if hi else s0; b_ = np.maximum(s0, ix - lo + 1); return cs[b_] - cs[a_], b_ - a_
    LIMS = {k_: np.asarray(v_, float) for k_, v_ in (read.get('limits') or {}).items()}; LPOS = B.get('limit_positions') or {}; LSOFT = float((rel.get('limits') or {}).get('soft') or 0.75); MFL = float(B.get('miss_timing_floor') or 0.0); OUT = {name: np.zeros(len(G)) for name in ['General'] + SK}; MKH = float(B['slider_marks'].get('head') or 0.0); hd = np.isin(np.asarray(read['note_idx']), np.asarray(sliders['note_idx'])) if len(sliders['note_idx']) else np.zeros(n, bool); HEADS = np.zeros(len(G))   # slider heads as marks of Slider tech (fit v14, iyc 2026-12-01 08:57: in full), each read as General reads a note
    def tparts(v):
        sp = s_ + CF_ * KN['s'] * np.logaddexp(0, (U_ - np.clip(KP['mean'] + KP['slope'] * v, KP['low'], KP['high'])) / KN['s']) + slow
        for nm_, lc_ in LIMS.items(): lp_ = LPOS[nm_]; sp = sp + lc_ * LSOFT * np.logaddexp(0, (R_ - np.clip(lp_['mean'] + lp_['slope'] * v, lp_['low'], lp_['high'])) / LSOFT)   # fit v15's limits: timing widens from a tap rate on, and where that starts rises with the level
        sd = np.exp(sp - A0T - KAP * v); Zc = 0.0; M1 = 0.0; H1 = 0.0
        for p_, g_ in MIX: s2 = g_ * sd; ew = np.exp(-0.5 * (w5 / s2) ** 2); Zc = Zc + p_ * (2 * _ndtr(w5 / s2) - 1); M1 = M1 + p_ * s2 * R2PI * (1 - ew); H1 = H1 + p_ * (s2 * R2PI * (np.exp(-0.5 * (c65 / s2) ** 2) - ew) - c65 * 2 * (_ndtr(w5 / s2) - _ndtr(c65 / s2)))
        return sd, M1 / (Zc + 1e-300) / w3, np.maximum(H1, 0) / (Zc + 1e-300) / w3
    def forward(TP):
        """fit v15, the state of the play. Every note's chance of a miss of each kind at every level, worked out note by note from the first: a note is read with no miss in
        the 200 notes before (the reading as given), with a miss in the 16 before, or between the two, each by how likely that state is at the level; the note before missed
        is the second state for certain. Everything a note's chance rests on lies before it, so one pass forward is exact (the rounds used without the states are not: with
        the states the expected misses feed back too strongly for a few rounds to settle)."""
        ng = len(G); V = G[:, None]; EA = np.stack([t[1] for t in TP]); EH = np.stack([t[2] for t in TP]); PALL = np.zeros((ng, n, len(KINDS))); cA = np.zeros((n + 1, ng)); cH = np.zeros((n + 1, ng)); cP = np.zeros((n + 1, ng)); lg = np.zeros((n + 1, ng)); z = np.zeros(ng); pa_prev = z; hitA_prev = z; hitH_prev = z; W6 = WC[:, 6:].T; W1 = WC[:, 1:6].T; c0 = WC[:, 0] / MS[0]; X = np.zeros((ng, 5)); Mx = np.zeros((ng, 5)); TW = ((2, 4, True), (5, 16, True), (17, 50, False)); MW = ((2, 4, True), (5, 16, True), (17, 50, False), (51, 200, False), (201, 0, False))
        OCC = rel.get('state_occupancy'); none_of = lambda which, k_: np.exp(-OCC[which]['a'] * np.maximum(k_, 0.0) ** OCC[which]['b'])
        for i in range(n):
            fr_ = bool(fresh[i]); X[:, 0] = ((z if fr_ else hitA_prev) - MM[6]) / MS[6]; X[:, 1] = ((z if fr_ else hitH_prev) - MM[7]) / MS[7]
            for c_, (lo, hi, wipe) in enumerate(TW):
                a_, b_ = (max(0, i - hi), max(0, i - lo + 1)) if c_ < 2 else (max(0, i - 50), max(0, i - 16)); num = cA[b_] - cA[a_]; den = cH[b_] - cH[a_]; ok = den > 1e-6
                X[:, 2 + c_] = 0.0 if (wipe and fr_) else np.where(ok, (num / np.maximum(den, 1e-6) - MM[8 + c_]) / MS[8 + c_], 0.0)
            for c_, (lo, hi, wipe) in enumerate(MW):
                a_ = max(0, i - hi) if hi else 0; b_ = max(0, i - lo + 1); num = cP[b_] - cP[a_]; cnt = b_ - a_
                Mx[:, c_] = (0.0 if fr_ else num / (hi - lo + 1) / MS[1 + c_]) if wipe else ((num / cnt if cnt > 0 else z) / MS[1 + c_])
            E2 = ETA[i][None, :] - V + X @ W6 + Mx @ W1; m1 = (z if fr_ else pa_prev)[:, None]
            if OCC is None:   # misses falling one by one
                if fr_: q16 = np.ones(ng); q200 = np.exp(lg[max(0, i - 16)] - lg[max(0, i - 200)])
                else: top = lg[max(0, i - 1)]; q16 = np.exp(top - lg[max(0, i - 16)]); q200 = np.exp(top - lg[max(0, i - 200)])
            else:   # as measured on the fit's plays (fit-runner size_states.py): misses come in bunches, so k misses expected in a stretch leave it clean with chance exp(-a k^b)
                if fr_: q16 = np.ones(ng); q200 = none_of('clean', cP[max(0, i - 16)] - cP[max(0, i - 200)])
                else: top = cP[max(0, i - 1)]; q16 = none_of('recent', top - cP[max(0, i - 16)]); q200 = np.minimum(q16, none_of('clean', top - cP[max(0, i - 200)]))
            Em = E2 - SCL[i][None, :]; Er = Em + SRC[i][None, :]; P0 = (1 - q16)[:, None] * _sig(Er) + q200[:, None] * _sig(E2) + np.maximum(q16 - q200, 0.0)[:, None] * _sig(Em); P = (1 - m1) * P0 + m1 * _sig(Er + c0); PALL[:, i, :] = P
            pa = 1 - np.prod(1 - P, 1); hit = TM[i] * (1 - pa); hitA_prev = hit * EA[:, i]; hitH_prev = hit * EH[:, i]; pa_prev = pa; cA[i + 1] = cA[i] + hitA_prev; cH[i + 1] = cH[i] + hit; cP[i + 1] = cP[i] + pa; lg[i + 1] = lg[i] + np.log1p(-np.clip(pa, 0.0, 0.999999))
        return PALL
    def chain(TP):
        """fit v15, the state of the play, worked out exactly. Carried from note to note, at every level: how likely it is that the last miss lies 1, 2, 3 ... 200 notes back, or
        further (no miss in the 200 notes before). The note is read in each case: the note before missed; a miss 2 to 4, 5 to 16 back (the state 'a miss in the 16 notes
        before', and that miss counted in its own carry-over window); a miss 17 to 50, 51 to 200 back (between the two states, that miss in its window); none in 200 (the clean
        reading, the windows up to 200 empty). Windows further back than the last miss, and the timing of the notes before, are taken at what is expected, as without the
        states. A stretch that stays clean and a stretch that has broken are kept apart this way; one average chance per note fed forward (forward) slides to the broken one
        and expects too many misses (2026-12-08: two and a half times the misses made)."""
        ng = len(G); V = G[:, None]; EA = np.stack([t[1] for t in TP]); EH = np.stack([t[2] for t in TP]); K_ = len(KINDS); PALL = np.zeros((ng, n, K_)); cA = np.zeros((n + 1, ng)); cH = np.zeros((n + 1, ng)); cP = np.zeros((n + 1, ng)); z = np.zeros(ng); hitA_prev = z; hitH_prev = z; W6 = WC[:, 6:].T; c0 = WC[:, 0] / MS[0]; X = np.zeros((ng, 5)); TW = ((2, 4, True), (5, 16, True), (17, 50, False)); MW = ((2, 4, True), (5, 16, True), (17, 50, False), (51, 200, False), (201, 0, False)); AW = (WC[:, 1:6] / MS[1:6]).T   # windows x kinds: what a share of 1 in a carry-over window is worth
        S = 201; pi = np.zeros((ng, S)); pi[:, S - 1] = 1.0; cls = np.r_[0, [1] * 3, [2] * 12, [3] * 34, [4] * 150, 5]; own = {1: (0, 3.0), 2: (1, 12.0), 3: (2, 34.0), 4: (3, 150.0)}; SH = np.zeros((6, ng, 5))
        for i in range(n):
            fr_ = bool(fresh[i]); X[:, 0] = ((z if fr_ else hitA_prev) - MM[6]) / MS[6]; X[:, 1] = ((z if fr_ else hitH_prev) - MM[7]) / MS[7]
            for c_, (lo, hi, wipe) in enumerate(TW):
                a_, b_ = (max(0, i - hi), max(0, i - lo + 1)) if c_ < 2 else (max(0, i - 50), max(0, i - 16)); num = cA[b_] - cA[a_]; den = cH[b_] - cH[a_]; ok = den > 1e-6
                X[:, 2 + c_] = 0.0 if (wipe and fr_) else np.where(ok, (num / np.maximum(den, 1e-6) - MM[8 + c_]) / MS[8 + c_], 0.0)
            mf = []
            for c_, (lo, hi, wipe) in enumerate(MW):
                a_ = max(0, i - hi) if hi else 0; b_ = max(0, i - lo + 1); num = cP[b_] - cP[a_]; cnt = b_ - a_; mf.append((z if fr_ else num / (hi - lo + 1)) if wipe else (num / cnt if cnt > 0 else z))
            SH[:] = 0.0
            for c in range(6):
                for w_ in range(5):
                    if c == 5 and w_ < 4: continue                      # no miss in the 200 before: those windows are empty
                    if c in own and w_ < own[c][0]: continue            # windows nearer than the last miss are empty
                    if fr_ and w_ < 2: continue                         # after a break the two nearest windows start again (as in the fit)
                    SH[c, :, w_] = (1.0 / own[c][1] + mf[w_] * (own[c][1] - 1.0) / own[c][1]) if (c in own and w_ == own[c][0]) else mf[w_]
            base = ETA[i][None, :] - V + X @ W6; LG = base[None] + SH @ AW; sc = SCL[i][None, :]; sr = SRC[i][None, :]
            if fr_: LG[:5] -= sc                                        # after a break the nearest windows read empty, so no note is in the state 'a miss in the 16 before'
            else: LG[:3] += sr - sc; LG[3:5] -= sc; LG[0] += c0
            PC = _sig(LG); pac = 1 - np.prod(1 - PC, 2); mass = np.stack([pi[:, 0], pi[:, 1:4].sum(1), pi[:, 4:16].sum(1), pi[:, 16:50].sum(1), pi[:, 50:200].sum(1), pi[:, 200]]); P = (mass[:, :, None] * PC).sum(0); PALL[:, i, :] = P; pa = (mass * pac).sum(0)
            sv = pi * (1.0 - pac.T[:, cls]); pi = np.empty_like(sv); pi[:, 0] = pa; pi[:, 1:] = sv[:, :-1]; pi[:, S - 1] += sv[:, S - 1]
            hit = TM[i] * (1 - pa); hitA_prev = hit * EA[:, i]; hitH_prev = hit * EH[:, i]; cA[i + 1] = cA[i] + hitA_prev; cH[i + 1] = cH[i] + hit; cP[i + 1] = cP[i] + pa
        return PALL
    SMODE = (B.get('state_reading') or 'chain') if SCL is not None else None   # 'chain' (the standing way), 'average' (one chance per note fed forward) and 'clean' (every note read with no miss before it) are kept to be set beside each other
    if SMODE == 'clean': SCL = None; SRC = None
    TPS = [tparts(v) for v in G] if SCL is not None else None; PALL = (chain(TPS) if SMODE == 'chain' else forward(TPS)) if SCL is not None else None
    KMS = np.zeros((len(KINDS), len(G)))   # the misses expected of each kind (fit v15: the anchors are sized per kind on the misses made); handed out with the halves
    CMR = bool(B.get('carried_misses_read')); NZC = len(rel['inputs']['in_log']) + len(rel['inputs']['in_raw']); WMC = np.array([np.array(rel['miss'][k]['w'])[NZC:NZC + 3] for k in KINDS])   # per kind: the weights of 'the note 1 / 2 / 3 back was missed'
    HALF = np.zeros((2, len(G)))   # the misses expected of every other note (the two halves the shared timing line is sized on); handed out only when asked
    for gi, v in enumerate(G):
        sd, Ea, Eh = TPS[gi] if TPS is not None else tparts(v); P = _sig(ETA - v) if PALL is None else PALL[gi]; pa = np.zeros(n)
        for _ in range(0 if SCL is not None else 3):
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
            E2 = ETA - v + X @ WC[:, 6:].T + Mx @ WC[:, 1:6].T
            if CMR:   # the reduced fit v15: the rulers' own inputs 'the note 1, 2, 3 back was missed' are read too (they were left out before: the twins fault found 2026-12-09). They are not wiped after a break, as in the fit
                p1 = np.r_[0.0, pa[:-1]]; p2 = np.r_[0.0, 0.0, pa[:-2]][:n]; p3 = np.r_[0.0, 0.0, 0.0, pa[:-3]][:n]; E2 = E2 + p2[:, None] * WMC[:, 1][None, :] + p3[:, None] * WMC[:, 2][None, :]
                P = (1 - p1)[:, None] * _sig(E2) + p1[:, None] * _sig(E2 + WMC[:, 0][None, :] + (~fresh).astype(float)[:, None] * (WC[:, 0] / MS[0])[None, :]); pa = 1 - np.prod(1 - P, 1)
            else: P = (1 - m1)[:, None] * _sig(E2) + m1[:, None] * _sig(E2 + WC[:, 0] / MS[0]); pa = 1 - np.prod(1 - P, 1)
        anyp = 1 - np.prod(1 - P, 1); HALF[0, gi] = anyp[::2].sum(); HALF[1, gi] = anyp[1::2].sum(); stp = _stepc(sd, 0.0, w3, w1, w5, MIX); gen_ = 1 - (1 - anyp) * stp; OUT['General'][gi] = float(gen_.sum()); HEADS[gi] = float(gen_[hd].sum()); KMS[:, gi] = P.sum(0)
        for name, (ks, wm, wt) in BW.items():
            p = np.clip(P[:, ks].sum(1), 0, 0.999)
            if MFL: oth = np.clip(anyp - p, 0.0, 1.0); OUT[name][gi] = float((wm * p + wt * (p + MFL * oth + (1 - p - oth) * (1 - stp))).sum())   # a miss of another kind loses the floor's share of the timing claim (play.play_values counts the same way)
            else: OUT[name][gi] = float((wm * p + wt * (1 - (1 - p) * stp)).sum())
    SL = B['slider_lines']; MK = B['slider_marks']; se = np.zeros(len(G))
    if len(sliders['note_idx']):
        for gi, v in enumerate(G): se[gi] = float((MK['tail'] * _sig(sliders['tail_eta'] + SL['tails']['mean'] + SL['tails']['slope'] * v) + MK['tick'] * sliders['ticks'] * _sig(sliders['tick_eta'] + SL['ticks']['mean'] + SL['ticks']['slope'] * v)).sum())
    OUT['General'] = OUT['General'] + se; OUT['Slider tech'] = se + MKH * HEADS
    res = dict(format_version=EXPECT_FORMAT_VERSION, levels=[float(x) for x in G], boards={k: v for k, v in OUT.items()}, speed_bpm_held=b3, speed_factor=fac, sliders=len(sliders['note_idx']))
    if halves: res['half_misses'] = HALF; res['kind_misses'] = KMS
    return res
def expected_timing(N, levels, rel, B):
    """What the model expects of timing on every note of one map at given levels (asked by iyc 2026-12-01 07:58 through the app session, round 8). N: the map entry's
    scoring notes as records. levels: one level in points for everything, or {board id: points} (the player's own; boards left out or None fall back to General's, and if
    General is missing too, to the average of those given).
    Which level sets a note's timing: the timing ruler is one ruler, so a note has one spread at one level. With levels per board, the note's level is the average of the
    player's levels on the boards that claim the note's timing, weighed by their timing claims (Speed's with its claim factor); a note no board claims takes General's.
    The same rule with the miss claims gives the level its miss chance is read at.
    Read clean: no carry-over. For timing that is exact (the boards' expected timing has no carry-over in it); for the miss chance it leaves out what earlier misses add.
    Per note: spread_ms = the spread (standard deviation) of the hit error among hits, real ms (the note's unstable rate is 10 x this); p_300, p_100, p_50 = the chance
    of each result given the note is hit; marks = the timing marks expected lost on a hit (a 100 = 2/3, a 50 = 5/6, as General counts them); p_miss = the chance of a miss.
    Whole map: expected misses, 100s, 50s, accuracy (note results only: 300 = 1, 100 = 1/3, 50 = 1/6, miss = 0; slider ticks and tails are not in it) and unstable rate
    (10 x the spread of all expected hits together; a player's own steady early or late offset is not in it)."""
    KINDS = rel['kinds']; SK = B['skill_boards']; KP = B['knee_fast_position']; KN = rel['knee']; MIX = B['timing_mix']; PTS = B['points']['per_level']; REF = B['points']['reference_level']; A0T = B['timing_line']['intercept']; KAP = B['timing_line']['kappa']; ids = {b['name']: b['id'] for b in B['boards']}; n = len(N)
    f = lambda k: np.array([np.nan if r.get(k) is None else float(r[k]) for r in N], float); g = B['level_grid']; lv = lambda p: float(np.clip(p / PTS + REF, g['low'], g['high']))
    if isinstance(levels, dict):
        given = {k: lv(v) for k, v in levels.items() if v is not None}; base = given.get(ids['General'], float(np.mean(list(given.values()))) if given else 0.0); fac = np.nan_to_num(f('speed_claim_factor'), nan=1.0)
        def blend(kind):
            num = np.zeros(n); den = np.zeros(n)
            for b in SK: w = np.nan_to_num(f('claim_%s_%s' % (kind, ids[b]))) * (fac if b == 'Speed' else 1.0); w = np.where(w > B['claim_floor'], w, 0.0); num += w * given.get(ids[b], base); den += w
            return np.where(den > 0, num / np.maximum(den, 1e-12), base)
        vt, vm = blend('timing'), blend('miss')
    else: vt = vm = np.full(n, lv(float(levels)))
    od = f('od_eff'); w3 = 80 - 6 * od; w1 = 140 - 8 * od; w5 = 200 - 10 * od; u = f('knee_u'); r10 = f('knee_r10'); tap = np.array([bool(r.get('knee_tapped')) for r in N], float); pos = np.clip(KP['mean'] + KP['slope'] * vt, KP['low'], KP['high'])
    lim = 0.0; LSOFT = float((rel.get('limits') or {}).get('soft') or 0.75)
    for nm_, lp_ in (B.get('limit_positions') or {}).items(): lim = lim + np.nan_to_num(f(LIMIT_KEYS[nm_])) * LSOFT * np.logaddexp(0, (r10 - np.clip(lp_['mean'] + lp_['slope'] * vt, lp_['low'], lp_['high'])) / LSOFT)   # fit v15's limits, as in expected_marks
    sd = np.exp(f('timing_reading') + f('knee_cf') * KN['s'] * np.logaddexp(0, (u - pos) / KN['s']) + f('knee_cd') * KN['s2'] * np.logaddexp(0, (KN['QA'] - r10) / KN['s2']) * tap + lim - A0T - KAP * vt)
    def Pw(w): return sum(p_ * (2 * _ndtr(w / (sg * sd)) - 1) for p_, sg in MIX)
    P5 = Pw(w5) + 1e-300; p300 = Pw(w3) / P5; p100 = (Pw(w1) - Pw(w3)) / P5; p50 = 1 - p300 - p100; var = 0.0
    for p_, sg in MIX: s_ = sg * sd; a_ = w5 / s_; var = var + p_ * s_ * s_ * ((2 * _ndtr(a_) - 1) - 2 * a_ * np.exp(-0.5 * a_ * a_) / math.sqrt(2 * math.pi))   # the part of each curve inside the 50 window
    var = var / P5; pm = 1 - np.prod(1 - np.stack([_sig(f('hard_' + k) - vm) for k in KINDS], 1), 1); q = p300 + p100 / 3 + p50 / 6; hit = 1 - pm; r3 = lambda x: [None if v != v else round(float(v), 4) for v in x]
    notes = dict(note_idx=[r['note_idx'] for r in N], level_timing=[round(float(PTS * (v - REF)), 1) for v in vt], spread_ms=[None if v != v else round(float(math.sqrt(v)), 2) for v in var], p_300=r3(p300), p_100=r3(p100), p_50=r3(p50), marks=r3(1 - q), p_miss=r3(pm))
    ok = np.isfinite(var) & np.isfinite(pm); H = float(hit[ok].sum())
    whole = dict(notes=int(ok.sum()), expected_misses=float(pm[ok].sum()), expected_100s=float((hit * p100)[ok].sum()), expected_50s=float((hit * p50)[ok].sum()), expected_accuracy=float((hit * q)[ok].sum() / max(int(ok.sum()), 1)), expected_unstable_rate=float(10 * math.sqrt((hit * var)[ok].sum() / H)) if H > 0 else None)
    return dict(notes=notes, map=whole)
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

def expected_ur_table(N, rel, B, at_points=0.0, every=2):
    """A small table for the expected unstable rate of a whole map at any levels, so that a play's "UR against expected" needs neither the map's notes nor a pass over them
    (core 1.0.17; the app's round 10, B). by_level: the expected unstable rate with every board at the same level, at every `every`-th level of the grid. board_weights: how
    much each skill board's level counts for this map's timing (the notes' timing claims, weighed by how much each note adds to the map's spread at `at_points`); 'general'
    holds the notes no board claims. A player's level for the map's timing = the weights times the player's levels; the table is read there (expected_ur_at). weight_spread: how unevenly those claims sit on the
    map's notes, for the second-order part. Exact when the player's levels are all equal; with uneven levels within about 1% typically (a note's log spread is close to a
    straight line of its level; the speed knee is the part that is not)."""
    g = B['level_grid']; PTS = B['points']['per_level']; REF = B['points']['reference_level']; G = np.arange(g['low'], g['high'] + 0.01, g['step'])[::every]; ids = {b['name']: b['id'] for b in B['boards']}; SK = B['skill_boards']; n = len(N)
    ur = [expected_timing(N, float(PTS * (v - REF)), rel, B)['map']['expected_unstable_rate'] for v in G]; E = expected_timing(N, float(at_points), rel, B)['notes']
    f = lambda k: np.array([np.nan if r.get(k) is None else float(r[k]) for r in N], float); fac = np.nan_to_num(f('speed_claim_factor'), nan=1.0); sp = np.array([np.nan if v is None else v for v in E['spread_ms']], float); pm = np.array([np.nan if v is None else v for v in E['p_miss']], float); wt = np.nan_to_num((1 - pm) * sp * sp); W = np.zeros((n, len(SK)))
    for q, b in enumerate(SK): w = np.nan_to_num(f('claim_timing_%s' % ids[b])) * (fac if b == 'Speed' else 1.0); W[:, q] = np.where(w > B['claim_floor'], w, 0.0)
    den = W.sum(1); tot = float(wt.sum()); sh = W / np.maximum(den, 1e-12)[:, None]
    bw = {ids[b]: (float((wt * sh[:, q]).sum() / tot) if tot > 0 else 0.0) for q, b in enumerate(SK)}; bw['general'] = float((wt * (den <= 0)).sum() / tot) if tot > 0 else 1.0
    keys = [ids[b] for b in SK] + ['general']; SH = np.concatenate([sh, (den <= 0)[:, None].astype(float)], 1); mu = np.array([bw[k_] for k_ in keys]); C = ((SH - mu).T * wt) @ (SH - mu) / tot if tot > 0 else np.zeros((len(keys), len(keys)))   # how unevenly the boards' claims are spread over the map's notes: the second-order part of the reading
    return dict(levels=[float(PTS * (v - REF)) for v in G], by_level=[None if u is None else round(float(u), 3) for u in ur], board_weights={k: round(v, 5) for k, v in bw.items()}, weight_order=keys, weight_spread=[[round(float(x), 6) for x in row] for row in C], kappa_per_point=float(B['timing_line']['kappa'] / PTS), at_points=float(at_points))
def expected_ur_at(table, levels, B):
    """the expected unstable rate read off a map's table (expected_ur_table) at a player's levels. levels: one number of points, or {board id: points}; a board left out or None
    falls back to General's, and if General is missing too, to the average of those given. Returns (expected unstable rate, the level in points the table was read at); (None, None) when the table is empty or no level is given."""
    if not table or not table.get('by_level') or any(u is None for u in table['by_level']): return None, None
    if isinstance(levels, dict):
        given = {k: float(v) for k, v in levels.items() if v is not None}
        if not given: return None, None
        base = given.get('general', float(np.mean(list(given.values())))); lv = sum(w * given.get(b, base) for b, w in table['board_weights'].items())
        L = np.array([given.get(b, base) for b in table.get('weight_order', [])], float); adj = float(table['kappa_per_point'] ** 2 * (L @ np.asarray(table['weight_spread'], float) @ L)) if len(L) else 0.0   # uneven levels on a map whose notes are claimed unevenly: wider than the one-level reading (second order)
    elif levels is None: return None, None
    else: lv = float(levels); adj = 0.0
    X = np.asarray(table['levels'], float); Y = np.log(np.asarray(table['by_level'], float)); return float(np.exp(np.interp(lv, X, Y) + adj)), float(lv)
