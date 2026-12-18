"""predict.py - core 1.0.23 (release fit v16): THE PREDICTION CALL.

iyc 2026-12-15 18:14: "the model should be able to make perdictions about plays from the levels + the player modeling that is much better than just the levels."
18:17 ("yes and yes"): player modelling feeds PREDICTIONS only, never scores or levels; two numbers side by side, "expected at these levels" and "predicted for this
player". 21:11: every piece has to work from the player's own plays as the app holds them, under rulers that stay fixed. 2026-12-16: the own slope past each tapping
limit stays in (11:35), the own tapping limits on the miss side stay in (12:11), the own curve by tap rate is in, and past the fastest tap rate the player has played
the player's own parts are HELD at their value there (12:11).

TWO CALLS
    own_numbers(plays, S)       a player's own numbers from the player's plays. A play is what the core keeps for it: dict(read=<the map's reading, rulers.read_map>, rate=<the rate of play, 1.5 with Double Time>,
                                y=<missed, per note>, err=<timing error in ms, per note, nan where missed>, ts=<when it was played>). S = settings(rel, B).
    predict(read, own, S)       one map for that player: misses, 100s, 50s, accuracy (%), unstable rate (and, given the map's slider reading, dropped tails and missed ticks), at every stage of STAGES,
                                and under 'notes_past_limits' how much of the map is past the player's own limits; the first stage is "expected at these
                                levels", the last "predicted for this player".
Nothing here touches a ruler, a board or a level. THE STAGES follow the rungs of fit-runner play_test.py (the grading of every piece on later plays):
    levels      the player's own level on the miss ruler and on the timing ruler (the latest plays count more), the limits where they start at that level
    costs       + own costs of the chain length and of cursor control, own sizes of the five terms; on timing also own slider-head and kind-of-note constants
    limits      + where the player's own stream, jump and burst limit start
    runs        + where the stream limit starts by the note's place in its run (the 3rd or 4th note, 5th to 8th, 9th to 16th, 17th to 32nd, 33rd and on)
    ar          + own approach-rate curve
    slopes      + own slope past each limit (timing) and own limits on the miss side
    tap         + own curve by tap rate for runs and for singles and doubles, held past the tap rates the player has played
How each is sized: from the player's notes with the ruler's reading as a fixed offset, THE RECENT PLAYS COUNTING MORE (iyc 2026-12-16 14:50: "the predictions should use recent
data where possible": every own number is sized with each play back counting less, half every HALF_LIFE plays), pulled to "no change" in proportion to how little the player has (the pulls
are play_test.py's: 10 expected misses, 300 hits). The timing side reads a hit's error with the hit window's bound (variance 1 / (1 / spread^2 + 3 / w5^2))."""
import math
import numpy as np
import game_rules
STAGES = ('levels', 'costs', 'limits', 'runs', 'ar', 'slopes', 'tap')
KAPPA_M, KAPPA_T, AR_H = 10.0, 300.0, 0.25
AR_GRID = np.arange(4.0, 11.75, 0.05)
TAP_GRID = np.arange(80.0, 400.0, 5.0); TAP_H = 10.0
POS_GRID = np.arange(8.0, 40.01, 0.5)
HALF_LIFE = 150.0      # plays: how fast older plays lose weight in the player's two levels
SLOPE_MAX, LM_MIN, LM_MAX, PAST = 1.0, -0.5, 2.0, 0.05
LIMITS = ('stream limit', 'jump limit', 'burst limit')
RUN_EDGES = (3, 5, 9, 17, 33); RUN_NAMES = ('3rd or 4th note', '5th to 8th', '9th to 16th', '17th to 32nd', '33rd and on')   # the stream limit by the note's place in its run (fit-runner limits_runs16.py, step 78: 12 of 13 players, p 0.0004 on the hits the limit touches)
ATTEMPTS = {'accuracy': {'K': 1.0, 'steps': [0.0, 0.7364, 1.2765, 1.6471, 1.5636]}, 'misses': {'K': 1.0, 'steps': [0.0, -1.4665, -2.5588, -3.0387, -3.2274]}, 'ur': {'K': 1.0, 'steps': [0.0, -4.9727, -8.0594, -10.4524, -11.4291]}}   # evolution over attempts (fit-runner predict_attempts_sessions16.py, step 78, sized on the 13 players' earlier plays): the share of the map's own offset carried on is n / (n + K); steps = what none, 1, 2, 3 to 5, 6 and more earlier attempts add
TERMS = ('hd_on', 'stamina', 'lowar', 'ov_far', 'ov_adj')
MIX = ((0.892, 0.839), (0.108, 1.89))
_erf = np.vectorize(math.erf)
def _ndtr(x): return 0.5 * (1.0 + _erf(np.asarray(x, float) / math.sqrt(2.0)))
def _sig(x): return 1.0 / (1.0 + np.exp(-np.clip(x, -40, 40)))
def settings(rel, B):
    """what the call needs of a release: the limits' bend and the line of where they start by level, and the miss ruler's anchor"""
    L = rel.get('limits') or {}; LP = B.get('limit_positions') or {}
    return dict(soft=float(L.get('soft') or 0.75), line={n_: (float(v['mean']), float(v['slope'])) for n_, v in LP.items()}, anchor=float((B.get('anchors') or {}).get((rel.get('kinds') or ['any'])[0], 0.0)), kind=(rel.get('kinds') or ['any'])[0], slider_lines=B.get('slider_lines') or {}, slider_marks=B.get('slider_marks') or {})
def ar_of(vis):
    """the approach rate as played, from the visible time in ms"""
    vis = np.asarray(vis, float); return np.where(vis > 450.0, (1800.0 - vis) / 120.0, 5.0 + (1200.0 - vis) / 150.0)
def notes_of(read, S, rate=1.0):
    """the arrays of one map's notes the call works on. rate = the rate of play (1.5 with Double Time): the reading's overall difficulty is the one whose 300 window is right at that rate, so the 100 and the 50 window are worked back from it (80 - 6 OD, 140 - 8 OD, 200 - 10 OD in the map's own time, over the rate)"""
    o = read['own']; n = len(read['note_idx']); r10 = np.asarray(read['r10'], float); ln = np.asarray(read['ln'], float); close = np.asarray(read['dist'], float) < 2; run = ln >= 0.807; head = np.asarray(read['head'], bool)
    lw = {n_: np.asarray(read['limits'][n_], float) if n_ in (read.get('limits') or {}) else np.zeros(n) for n_ in LIMITS}; w3p_, w1_, w5_, w3 = game_rules.windows_at(np.asarray(read['od'], float), rate)
    return dict(n=n, eta=np.asarray(read['eta'][S['kind']], float), snc=np.asarray(read['snc'], float) - 0.5 * np.log(1.0 - np.clip(np.asarray(o['rho'], float), 0.0, 0.95) ** 2), r10=r10, tap=10.0 * r10, head=head.astype(float),
                band=np.clip(np.searchsorted(RUN_EDGES, 2.0 * (2.0 ** ln - 1.0) + 1.0 + 1e-6, side='right') - 1, 0, len(RUN_EDGES) - 1), kinds=np.column_stack([run & close & ~head, run & ~close & ~head, ~run & ~close & ~head]).astype(float), tk=np.column_stack([run & close, ~run & close]), lw=lw,
                cost=np.column_stack([np.nan_to_num(np.asarray(read['st_length'], float)), np.asarray(o['acl'], float)] + [np.asarray(o[t], float) for t in TERMS]), ar=ar_of(o['vis_ms']), w3=w3, w1=w1_, w5=w5_)
def _stack(plays, S):
    A = [notes_of(p['read'], S, float(p.get('rate') or 1.0)) for p in plays]; cat = lambda k: np.concatenate([a[k] for a in A]); D = {k: cat(k) for k in ('eta', 'snc', 'r10', 'tap', 'head', 'kinds', 'tk', 'cost', 'ar', 'w5', 'band')}; D['lw'] = {n_: np.concatenate([a['lw'][n_] for a in A]) for n_ in LIMITS}
    D['y'] = np.concatenate([np.asarray(p['y'], float) for p in plays]); D['e'] = np.concatenate([np.asarray(p['err'], float) for p in plays]); order = np.argsort(np.argsort([-float(p.get('ts') or 0.0) for p in plays]))
    D['age'] = np.concatenate([np.full(a['n'], float(order[i])) for i, a in enumerate(A)]); D['play'] = np.concatenate([np.full(a['n'], i) for i, a in enumerate(A)]); return D
def _rise(r10, c, soft): return soft * np.logaddexp(0.0, (r10 - c) / soft)
def _curve(x, num, den, kappa, grid, h, thr, w=None):
    """made over expected along x, as play_test.ar_curve; past the last place with enough of the player's own notes (thr) the curve is held at its value there, on both sides"""
    if w is not None: num = num * w; den = den * w
    st = float(grid[1] - grid[0]); q = np.clip(np.round((x - grid[0]) / st).astype(int), 0, len(grid) - 1); N, Dn = np.bincount(q, num, len(grid)), np.bincount(q, den, len(grid))
    kx = np.arange(-int(4 * h / st), int(4 * h / st) + 1) * st; ker = np.exp(-0.5 * (kx / h) ** 2); Ns, Ds = np.convolve(N, ker, 'same'), np.convolve(Dn, ker, 'same'); ratio = (Ns + kappa) / (Ds + kappa)
    ratio = ratio / max(float((den * ratio[q]).sum() / max(den.sum(), 1e-12)), 1e-9); ok = np.flatnonzero(Ds >= thr)
    if len(ok): ratio[:ok[0]] = ratio[ok[0]]; ratio[ok[-1] + 1:] = ratio[ok[-1]]
    else: ratio[:] = 1.0
    return ratio, (float(grid[ok[0]]), float(grid[ok[-1]])) if len(ok) else None
def _logit_fit(y, off, X, lam, w=None, lo=None, hi=None):
    """the numbers b that best explain misses y with the ruler's reading off held fixed: logit = off + X b, each pulled to 0 with lam (a number per column)"""
    b = np.zeros(X.shape[1]); w = np.ones(len(y)) if w is None else w
    for _ in range(40):
        p = _sig(off + X @ b); g = X.T @ (w * (y - p)) - lam * b; H = (X * (w * p * (1 - p))[:, None]).T @ X + np.diag(lam + 1e-9); step = np.linalg.solve(H, g); b = b + step
        if lo is not None: b = np.clip(b, lo, hi)
        if np.abs(step).max() < 1e-7: break
    return b
def _erff(x):
    """the error function on an array (Abramowitz and Stegun 7.1.26, within 1.5e-7): fast enough for millions of hits"""
    x = np.asarray(x, float); a = np.abs(x); t = 1.0 / (1.0 + 0.3275911 * a); return np.sign(x) * (1.0 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * np.exp(-a * a))
def _parts(ls, e, w5):
    """the timing ruler's own reading of a hit (fit-runner b15tlib.parts): the log chance of a timing error e under log spread ls, and its slope in ls. The two-width curve, cut at the 50 window, with the hit window's bound; a few hits far out do not move it the way they move a plain average of squared errors"""
    x = np.exp(-2.0 * ls); k = 3.0 / (w5 * w5); sp = 1.0 / np.sqrt(x + k); num = 0.0; dnum = 0.0; Zt = 0.0; dZ = 0.0
    for pi_, sg in MIX: z = e / (sg * sp); q = w5 / (sg * sp); d_ = pi_ * np.exp(-0.5 * z * z) / (sg * sp); num = num + d_; dnum = dnum + d_ * (z * z - 1.0); Zt = Zt + pi_ * _erff(q / math.sqrt(2.0)); dZ = dZ + pi_ * 2.0 * q * np.exp(-0.5 * q * q) / math.sqrt(2.0 * math.pi)
    return np.log(num + 1e-300) - np.log(Zt + 1e-300), (dnum / (num + 1e-300) + dZ / (Zt + 1e-300)) * x / (x + k)
def _spread_fit(e, base, X, lam, w5, w=None, lo=None, hi=None):
    """the numbers b that best explain timing errors e as the timing ruler reads them: log spread = base + X b, each b pulled to 0 with lam"""
    b = np.zeros(X.shape[1]); w = np.ones(len(e)) if w is None else w; k = 3.0 / (w5 * w5); obj = lambda b_: float((w * _parts(base + X @ b_, e, w5)[0]).sum()) - 0.5 * float((lam * b_ * b_).sum()); f0 = obj(b)
    for _ in range(40):
        ls = base + X @ b; x = np.exp(-2.0 * ls); r = x / (x + k); g = X.T @ (w * _parts(ls, e, w5)[1]) - lam * b; H = (X * (w * 2.0 * r * r)[:, None]).T @ X + np.diag(lam + 1e-9); step = np.linalg.solve(H, g); step = step * min(1.0, 1.0 / max(np.abs(step).max(), 1e-12))
        for _h in range(6):
            b2 = b + step; b2 = np.clip(b2, lo, hi) if lo is not None else b2; f1 = obj(b2)
            if f1 >= f0: break
            step = step * 0.5
        if f1 < f0: break
        done = np.abs(b2 - b).max() < 1e-5; b, f0 = b2, f1
        if done: break
    return b
def _count_level(k, n, off, w):
    """one level c for counts: k of n with chance sigmoid(off + c). All the plays first, then moved toward the recent ones (w), pulled by KAPPA_M expected marks"""
    def fit(c, w_, lam):
        d = 0.0
        for _ in range(40):
            p = _sig(off + c + d); g = float((w_ * (k - n * p)).sum()) - lam * d; h_ = float((w_ * n * p * (1 - p)).sum()) + lam + 1e-9; st = g / h_; d += st
            if abs(st) < 1e-8: break
        return d
    c0 = fit(0.0, np.ones(len(k)), 0.0); return c0 + fit(c0, w, KAPPA_M)
def sliders_of(sl):
    return np.asarray(sl['tail_eta'], float), np.asarray(sl['tick_eta'], float), np.nan_to_num(np.asarray(sl['ticks'], float))
def own_numbers(plays, S):
    """a player's own numbers from the player's plays (see the head of this file). Returns a dictionary of plain numbers and lists (it can be kept as JSON)."""
    D = _stack(plays, S); n = len(D['y']); wt = 0.5 ** (D['age'] / HALF_LIFE); soft = S['soft']; own = dict(plays=len(plays), notes=int(n), misses=float(D['y'].sum()))
    clo, chi = np.quantile(D['cost'], 0.005, axis=0), np.quantile(D['cost'], 0.995, axis=0); Cc = np.clip(D['cost'], clo, chi); mu = Cc.mean(0); sd = np.where(Cc.std(0) > 1e-9, Cc.std(0), 1.0); Zc = (Cc - mu) / sd; own['cost_mean'] = mu.tolist(); own['cost_sd'] = sd.tolist(); own['cost_low'] = clo.tolist(); own['cost_high'] = chi.tolist(); one = np.ones((n, 1))   # an own cost or size is held at the edge of what the player has played (all but the outer half percent of the player's notes each side): past it only the shared ruler goes on
    # the miss side
    y = D['y']
    def lvl_m(off): c0 = float(_logit_fit(y, off, one, np.zeros(1))[0]); return c0 + float(_logit_fit(y, off + c0, one, np.full(1, KAPPA_M), w=wt)[0])   # the level: all the plays, then moved toward the latest plays (each play back counts less, half every HALF_LIFE plays)
    c_m = lvl_m(D['eta']); own['miss_level'] = c_m
    bm = _logit_fit(y, D['eta'] + c_m, np.c_[one, Zc], np.r_[0.0, np.full(Zc.shape[1], KAPPA_M)], w=wt); bm[0] = lvl_m(D['eta'] + c_m + Zc @ bm[1:]); own['miss_costs'] = bm.tolist(); lg = D['eta'] + c_m + np.c_[one, Zc] @ bm
    # the timing side (hits)
    h = np.isfinite(D['e']) & (y == 0); eh = D['e'][h]; w5h = D['w5'][h]; e2 = eh ** 2; k3 = 3.0 / w5h ** 2; r10h = D['r10'][h]; lvl = S['anchor'] - c_m; pos0 = {n_: float(np.clip(S['line'][n_][0] + S['line'][n_][1] * lvl, 6.0, 45.0)) if n_ in S['line'] else 25.0 for n_ in LIMITS}
    lim = lambda pos, m=h: sum(D['lw'][n_][m] * _rise(D['r10'][m], pos[n_], soft) for n_ in LIMITS); oh = np.ones((int(h.sum()), 1)); base0 = D['snc'][h] + lim(pos0)
    def lvl_t(base): t0 = float(_spread_fit(eh, base, oh, np.zeros(1), w5h)[0]); return t0 + float(_spread_fit(eh, base + t0, oh, np.full(1, KAPPA_T), w5h, w=wt[h])[0])
    c_t = lvl_t(base0); own['timing_level'] = c_t; own['limit_start_at_level'] = pos0
    Xt = np.c_[oh, Zc[h], D['head'][h][:, None], D['kinds'][h]]; lamt = np.r_[0.0, np.full(Xt.shape[1] - 1, KAPPA_T)]; bt = _spread_fit(eh, base0 + c_t, Xt, lamt, w5h, w=wt[h]); bt[0] = lvl_t(base0 + c_t + Xt[:, 1:] @ bt[1:]); own['timing_costs'] = bt.tolist()
    pos = dict(pos0); spr = S.get('limit_spread') or {}
    for n_ in LIMITS:   # where the player's own limit starts: the place on the grid that best explains the player's recent hits, held near the line of level by the spread of players around that line
        on = D['lw'][n_][h] != 0; wo = wt[h][on]   # iyc 2026-12-16 14:11: the limit is sized on the recent plays ("to accoun for player improvement"): each play back counts less, as for the level
        if wo.sum() < 300: continue
        rest = (D['snc'][h] + c_t + Xt @ bt + sum(D['lw'][m_][h] * _rise(r10h, pos[m_], soft) for m_ in LIMITS if m_ != n_))[on]; best = None   # only the hits the limit can touch tell one place from another
        for c in POS_GRID:
            sc = float((wo * _parts(rest + D['lw'][n_][h][on] * _rise(r10h[on], float(c), soft), eh[on], w5h[on])[0]).sum()) - 0.5 * ((c - pos0[n_]) / float(spr.get(n_, 3.5))) ** 2
            if best is None or sc > best[0]: best = (sc, float(c))
        pos[n_] = best[1]
    own['limit_start'] = pos; bt2 = _spread_fit(eh, D['snc'][h] + lim(pos) + c_t, Xt, lamt, w5h, w=wt[h]); bt2[0] = lvl_t(D['snc'][h] + lim(pos) + c_t + Xt[:, 1:] @ bt2[1:]); own['timing_costs_with_limits'] = bt2.tolist()
    # the stream limit by the note's place in its run: in each of five bands where the limit starts is sized again as the one place is (recent hits, held near the one place); a band with too few recent notes keeps the one place
    S0 = LIMITS[0]; posr = np.full(len(RUN_EDGES), float(pos[S0])); onh = D['lw'][S0][h] != 0; bandh = D['band'][h]; rest = D['snc'][h] + c_t + Xt @ bt2 + sum(D['lw'][m_][h] * _rise(r10h, pos[m_], soft) for m_ in LIMITS[1:])
    for b in range(len(RUN_EDGES)):
        m = onh & (bandh == b); wo = wt[h][m]
        if wo.sum() < 300: continue
        best = None
        for c in POS_GRID:
            sc = float((wo * _parts(rest[m] + D['lw'][S0][h][m] * _rise(r10h[m], float(c), soft), eh[m], w5h[m])[0]).sum()) - 0.5 * ((c - pos[S0]) / float(spr.get(S0, 3.5))) ** 2
            if best is None or sc > best[0]: best = (sc, float(c))
        posr[b] = best[1]
    own['stream_limit_by_run'] = posr.tolist(); PN = {n_: (posr[D['band']] if n_ == S0 else float(pos[n_])) for n_ in LIMITS}; limr = sum(D['lw'][n_][h] * _rise(r10h, PN[n_][h] if n_ == S0 else PN[n_], soft) for n_ in LIMITS)
    bt3 = _spread_fit(eh, D['snc'][h] + limr + c_t, Xt, lamt, w5h, w=wt[h]); bt3[0] = lvl_t(D['snc'][h] + limr + c_t + Xt[:, 1:] @ bt3[1:]); own['timing_costs_with_runs'] = bt3.tolist(); ls = D['snc'][h] + limr + c_t + Xt @ bt3
    var = lambda ls_: 1.0 / (np.exp(-2.0 * ls_) + k3)
    ph = D['play'][h].astype(int); cnt = np.maximum(np.bincount(ph), 1); m1 = np.bincount(ph, D['e'][h]) / cnt; own['offset_share'] = float(np.clip((cnt * m1 * m1).sum() / max(float(e2.sum()), 1e-9), 0.0, 0.5))   # the share of the player's squared timing error that is a play's own average early or late: the game's unstable rate is read around that average, the 300s, 100s and 50s are not
    # the approach-rate curves
    rm, _ = _curve(D['ar'], y, _sig(lg), KAPPA_M, AR_GRID, AR_H, 0.0, wt); rt, _ = _curve(D['ar'][h], np.minimum(e2 / var(ls), 50.0), np.ones(int(h.sum())), KAPPA_T, AR_GRID, AR_H, 0.0, wt[h]); own['ar_miss'] = rm.tolist(); own['ar_timing'] = rt.tolist()
    lg = lg + np.log(np.interp(D['ar'], AR_GRID, rm)); ls = ls + 0.5 * np.log(np.interp(D['ar'][h], AR_GRID, rt))
    # the own slope past each limit (timing) and the own limits on the miss side; past the fastest tap rate with the player's own notes they are held (top)
    top = {}; F = {}
    for n_ in LIMITS:
        on = (D['lw'][n_] != 0); past = on & (_rise(D['r10'], PN[n_], soft) > PAST); top[n_] = float(np.quantile(D['r10'][past], 0.995)) if past.sum() >= 20 else float(pos[n_]); F[n_] = on * _rise(np.minimum(D['r10'], top[n_]), PN[n_], soft)
    own['limit_top'] = top; XS = np.column_stack([F[n_][h] for n_ in LIMITS]); m2 = np.array([float((XS[:, q][XS[:, q] > PAST] ** 2).mean()) if (XS[:, q] > PAST).sum() >= 5 else 1.0 for q in range(3)])
    wmed = np.array([float(np.median(D['lw'][n_][D['lw'][n_] != 0])) if (D['lw'][n_] != 0).any() else 0.0 for n_ in LIMITS]); ds = _spread_fit(eh, ls, XS, KAPPA_T * m2, w5h, w=wt[h], lo=-np.maximum(wmed, 0.0), hi=np.full(3, SLOPE_MAX)); ds = np.where((XS > PAST).sum(0) >= 5, ds, 0.0); own['limit_slope'] = ds.tolist(); ls = ls + XS @ ds
    XM = np.column_stack([F[n_] for n_ in LIMITS]); m2m = np.array([float((XM[:, q][XM[:, q] > PAST] ** 2).mean()) if (XM[:, q] > PAST).sum() >= 5 else 1.0 for q in range(3)]); gm = _logit_fit(y, lg, XM, KAPPA_M * m2m, w=wt, lo=np.full(3, LM_MIN), hi=np.full(3, LM_MAX)); gm = np.where((XM > PAST).sum(0) >= 5, gm, 0.0); own['limit_miss'] = gm.tolist(); lg = lg + XM @ gm; own['miss_level_after_limits'] = lvl_m(lg); lg = lg + own['miss_level_after_limits']   # what the own limits add on fast notes is taken back off the level, so the player's misses as a whole stay what they are
    # the own curves by tap rate, two kinds of note, held past the tap rates the player has played
    own['tap_miss'] = []; own['tap_timing'] = []; own['tap_range'] = []
    for q in range(2):
        mk = D['tk'][:, q]; mh = mk[h]; cm, rgm = _curve(D['tap'][mk], y[mk], _sig(lg[mk]), KAPPA_M, TAP_GRID, TAP_H, 5.0, wt[mk]) if mk.sum() >= 50 else (np.ones(len(TAP_GRID)), None)
        ct, rgt = _curve(D['tap'][h][mh], np.minimum(e2[mh] / var(ls)[mh], 50.0), np.ones(int(mh.sum())), KAPPA_T, TAP_GRID, TAP_H, 300.0, wt[h][mh]) if mh.sum() >= 300 else (np.ones(len(TAP_GRID)), None)
        own['tap_miss'].append(cm.tolist()); own['tap_timing'].append(ct.tolist()); own['tap_range'].append(dict(misses=rgm, timing=rgt))
    # the slider marks (iyc 2026-12-16 15:08): the player's own level on dropped tails and on missed ticks, where the plays carry their sliders (sliders=the map's slider reading, tail=dropped or not per slider, ticks_missed=per slider)
    SP = [(i, p) for i, p in enumerate(plays) if p.get('sliders') is not None and len(p['sliders']['note_idx'])]
    if SP:
        te = np.concatenate([sliders_of(p['sliders'])[0] for _, p in SP]); ke = np.concatenate([sliders_of(p['sliders'])[1] for _, p in SP]); nt = np.concatenate([sliders_of(p['sliders'])[2] for _, p in SP]); tl = np.concatenate([np.asarray(p['tail'], float) for _, p in SP]); tm = np.concatenate([np.asarray(p['ticks_missed'], float) for _, p in SP])
        rank = np.argsort(np.argsort([-float(p.get('ts') or 0.0) for p in plays])); ws = np.concatenate([np.full(len(p['sliders']['note_idx']), 0.5 ** (float(rank[i]) / HALF_LIFE)) for i, p in SP])
        own['tail_level'] = _count_level(tl, np.ones(len(tl)), te, ws); own['tick_level'] = _count_level(np.minimum(tm, nt), nt, ke, ws) if nt.sum() > 0 else None; own['sliders'] = int(len(tl))
    return own
def predict(read, own, S, stages=STAGES, rate=1.0, sliders=None, detail=False, by_skill=False):
    """one map for one player at every stage: {stage: dict(misses, n100, n50, accuracy, ur, notes)}. Before the play: nothing missed, no tail dropped."""
    N = notes_of(read, S, rate); n = N['n']; soft = S['soft']; Zc = (np.clip(N['cost'], np.array(own['cost_low']), np.array(own['cost_high'])) - np.array(own['cost_mean'])) / np.array(own['cost_sd']); one = np.ones((n, 1)); out = {}
    lim = lambda pos: sum(N['lw'][n_] * _rise(N['r10'], pos[n_], soft) for n_ in LIMITS); bm = np.array(own['miss_costs']); Xt = np.c_[one, Zc, N['head'][:, None], N['kinds']]
    PN = {n_: (np.array(own['stream_limit_by_run'])[N['band']] if n_ == LIMITS[0] else float(own['limit_start'][n_])) for n_ in LIMITS}
    F = np.column_stack([(N['lw'][n_] != 0) * _rise(np.minimum(N['r10'], own['limit_top'][n_]), PN[n_], soft) for n_ in LIMITS])
    lg = N['eta'] + own['miss_level']; ls = N['snc'] + own['timing_level'] + lim(own['limit_start_at_level'])
    for st in STAGES:
        if st == 'costs': lg = lg + np.c_[one, Zc] @ bm; ls = ls + Xt @ np.array(own['timing_costs'])
        elif st == 'limits': ls = N['snc'] + own['timing_level'] + lim(own['limit_start']) + Xt @ np.array(own['timing_costs_with_limits'])
        elif st == 'runs': ls = N['snc'] + own['timing_level'] + lim(PN) + Xt @ np.array(own['timing_costs_with_runs'])
        elif st == 'ar': lg = lg + np.log(np.interp(N['ar'], AR_GRID, own['ar_miss'])); ls = ls + 0.5 * np.log(np.interp(N['ar'], AR_GRID, own['ar_timing']))
        elif st == 'slopes': lg = lg + F @ np.array(own['limit_miss']) + float(own.get('miss_level_after_limits') or 0.0); ls = ls + F @ np.array(own['limit_slope'])
        elif st == 'tap':
            for q in range(2): mk = N['tk'][:, q]; lg = lg + np.where(mk, np.log(np.interp(N['tap'], TAP_GRID, own['tap_miss'][q])), 0.0); ls = ls + np.where(mk, 0.5 * np.log(np.interp(N['tap'], TAP_GRID, own['tap_timing'][q])), 0.0)
        if st in stages: out[st] = marks(_sig(lg), ls, N, detail or by_skill); out[st]['ur'] *= math.sqrt(1.0 - float(own.get('offset_share') or 0.0))
    for st in out: out[st]['tails_dropped'] = 0.0; out[st]['ticks_missed'] = 0.0
    if sliders is not None and len(sliders['note_idx']):   # the slider marks: "expected at these levels" from the boards' lines of level, every later stage from the player's own two slider levels
        te, ke, nt = sliders_of(sliders); SL = S.get('slider_lines') or {}; v = S['anchor'] - own['miss_level']
        for st in out:
            ct = (SL['tails']['mean'] + SL['tails']['slope'] * v) if (st == 'levels' and 'tails' in SL) or own.get('tail_level') is None else own['tail_level']; ck = (SL['ticks']['mean'] + SL['ticks']['slope'] * v) if (st == 'levels' and 'ticks' in SL) or own.get('tick_level') is None else own['tick_level']
            out[st]['tails_dropped'] = float(_sig(te + ct).sum()); out[st]['ticks_missed'] = float((nt * _sig(ke + ck)).sum())
            if detail: out[st]['per_slider'] = dict(tail=_sig(te + ct), tick=_sig(ke + ck), ticks=nt)
    # core 1.0.25 (iyc 2026-12-17 19:04 "yes"): THE GAME'S OWN ACCURACY beside the note-results accuracy: the expected 300s, 100s, 50s and misses with the expected slider
    # ends and slider ticks (ticks and repeats), by the game's own weights (game_rules.accuracy). None when the call was given no sliders. Spinners are in neither.
    n_tails = float(len(sliders['note_idx'])) if sliders is not None else 0.0; n_ticks = float(np.asarray(sliders['ticks'], float).sum()) if sliders is not None and len(sliders['note_idx']) else 0.0
    for st in out:
        v = out[st]; v['game_accuracy'] = None if sliders is None else float(game_rules.accuracy(v['notes'] - v['misses'] - v['n100'] - v['n50'], v['n100'], v['n50'], v['misses'], n_tails - v['tails_dropped'], n_tails, n_ticks - v['ticks_missed'], n_ticks))
    if by_skill:   # iyc 2026-12-16 16:45: the expected marks lost per skill. A note is one mark: a miss loses it all, a 100 two thirds, a 50 five sixths (as accuracy counts them); each note's loss goes to the skill boards by their claims on it (the reading's claims: the misses' for the miss part, the timing's for the timing part); what no board claims is "unclaimed"
        CM = np.asarray(read['claim_miss'], float); CT = np.asarray(read['claim_timing'], float); MK = S.get('slider_marks') or {}
        for st in [k for k in out if k in STAGES]:
            pn = out[st]['per_note']; lm = pn['miss']; lt = (1.0 - pn['miss']) * (pn['p100'] * (2.0 / 3.0) + pn['p50'] * (5.0 / 6.0)); bs = {bd: dict(misses=float((lm * CM[:, q]).sum()), timing=float((lt * CT[:, q]).sum())) for q, bd in enumerate(read['boards'])}
            bs['unclaimed'] = dict(misses=float((lm * (1.0 - CM.sum(1))).sum()), timing=float((lt * (1.0 - CT.sum(1))).sum()))
            if 'tails_dropped' in out[st]: bs['Slider tech'] = dict(misses=0.0, timing=0.0, tails=float(MK.get('tail', 0.5)) * out[st]['tails_dropped'], ticks=float(MK.get('tick', 0.1)) * out[st]['ticks_missed'])
            for v in bs.values(): v['marks_lost'] = float(sum(v.values()))
            out[st]['by_skill'] = bs
            if not detail: out[st].pop('per_note', None)
    # how much of the map is past this player's limits (iyc 2026-12-16 15:08): per limit, the notes of its kind faster than where the player's own limit starts, and of those the notes faster than anything the player has played past it
    out['notes_past_limits'] = {n_: dict(notes_of_this_kind=int((N['lw'][n_] != 0).sum()), past_own_limit=int(((N['lw'][n_] != 0) & (N['r10'] > PN[n_])).sum()), past_fastest_played=int(((N['lw'][n_] != 0) & (N['r10'] > np.maximum(own['limit_top'][n_], PN[n_]))).sum()), limit_starts_bpm=round(10.0 * own['limit_start'][n_]), fastest_played_bpm=round(10.0 * own['limit_top'][n_])) for n_ in LIMITS}
    # core 1.0.25 (iyc 2026-12-17 19:04 "show it with a low confidence indicator"): a rate of play the rulers were never fitted on. The fits hold plays at the map's own
    # speed and under Double Time only (Half Time is out of the fits; a changed speed is never in the fit data), so any other rate is outside the tested range.
    tested = (1.0, float(game_rules.DOUBLE_TIME_RATE)); low = not any(abs(float(rate) - t) < 1e-6 for t in tested)
    out['confidence'] = dict(level='low' if low else 'normal', reasons=(['the rate of play %g is not one the model was fitted on (%s)' % (float(rate), ' and '.join('%g' % t for t in tested))] if low else []))
    return out
def marks(pm, ls, N, detail=False):
    """from every note's miss chance and log spread: misses, 100s, 50s, accuracy and unstable rate of the play (the two-width curve; a hit outside the 50 window is not a hit)"""
    sp = 1.0 / np.sqrt(np.exp(-2.0 * ls) + 3.0 / N['w5'] ** 2); p3 = np.zeros(len(pm)); p1 = np.zeros(len(pm)); p5 = np.zeros(len(pm)); var = np.zeros(len(pm))
    for a, f in MIX:
        sd = f * sp; q5 = N['w5'] / sd; p3 += a * (2 * _ndtr(N['w3'] / sd) - 1); p1 += a * (2 * _ndtr(N['w1'] / sd) - 1); p5 += a * (2 * _ndtr(q5) - 1); var += a * sd * sd * ((2 * _ndtr(q5) - 1) - 2 * q5 * np.exp(-0.5 * q5 * q5) / math.sqrt(2 * math.pi))
    p5 = np.maximum(p5, 1e-12); s3, s1, s5, v = p3 / p5, (p1 - p3) / p5, 1.0 - p1 / p5, var / p5; hit = 1.0 - pm; nh = max(float(hit.sum()), 1e-9)
    d = dict(notes=int(len(pm)), misses=float(pm.sum()), n100=float((hit * s1).sum()), n50=float((hit * s5).sum()), accuracy=float(100.0 * (hit * (s3 + s1 / 3.0 + s5 / 6.0)).sum() / len(pm)), ur=float(10.0 * math.sqrt(float((hit * v).sum()) / nh)))
    if detail: d['per_note'] = dict(miss=pm, p300=s3, p100=s1, p50=s5)   # every note's chance of a miss and, for a hit, of a 300, a 100 and a 50 (fit-runner total_error16.py)
    return d
def with_attempts(pred, earlier, A=None):
    """EVOLUTION OVER ATTEMPTS (iyc 2026-12-15, 2026-12-16 15:08). pred = one stage of predict() for a map; earlier = the player's earlier attempts at the same map and mods, each
    dict(accuracy=, misses=, ur=) of PLAYED LESS PREDICTED (the prediction of that attempt as this call gave it, without this part). Returns accuracy, misses and unstable rate
    for the next attempt: the map's own offset (the average over the earlier attempts, n / (n + K) of it) and what the number of earlier attempts adds. Attempts within the
    same session and from earlier sessions are taken together: split, they predicted no better (step 78). The 100s and 50s are not moved by this part."""
    A = A or ATTEMPTS; n = len(earlier); q = 0 if n == 0 else 1 if n == 1 else 2 if n == 2 else 3 if n <= 5 else 4; out = {}
    # core 1.0.25 (iyc 2026-12-17 19:04 "yes"): AN EARLIER ATTEMPT WITH NO PREDICTION IS COUNTED BUT HAS NO OFFSET. An entry that is None, or whose measure is None (a
    # play among the player's oldest, which the app does not predict; a play with no unstable rate), adds to the number of earlier attempts, so the step for a repeat is
    # right, and is left out of the average of played less predicted; the trust in that average goes by how many attempts it rests on.
    for m in ('accuracy', 'misses', 'ur'):
        got = [float(e_[m]) for e_ in earlier if e_ is not None and e_.get(m) is not None]; k = len(got)
        v = pred[m] + (k / (k + A[m]['K']) * float(np.mean(got)) if k else 0.0) + A[m]['steps'][q]; out[m] = float(min(v, 100.0)) if m == 'accuracy' else float(max(v, 0.0))
    return dict(out, earlier_attempts=n, earlier_attempts_with_offset=sum(1 for e_ in earlier if e_ is not None and e_.get('accuracy') is not None))

# ---------------------------------------------------------------- the progression over the next attempts, and the own learning size (a description)
# attempts16.py - core draft for fit v16 (with predict16.py: the prediction call): THE PROGRESSION OVER THE NEXT ATTEMPTS (iyc 2026-12-16 15:48: "can you make the call
# give the progression of the next 3 attempts?").
# 
#     next_attempts(pred, earlier, count=3)
# 
# pred = one stage of predict16.predict() for a map (accuracy, misses, ur: "predicted for this player"); earlier = the player's earlier attempts at the same map and mods,
# each dict(accuracy=, misses=, ur=) of PLAYED LESS PREDICTED. Returns a list, one entry per coming attempt: the next attempt, the one after it, and so on, each with
# accuracy, misses, unstable rate and how many attempts will have come before it.
# HOW: the first entry is predict16.with_attempts (graded, step 78). For the attempts after it nothing has been played yet, so the map's own offset stays what the attempts
# so far say, and only the attempt number moves on: one more attempt before, then two more. So the progression is the measured worth of having played a map 0, 1, 2, 3 to
# 5, 6 and more times before (misses about 1.5 fewer after the first attempt, 2.6 after two, 3.1 after three), laid on this player's prediction for this map. It flattens
# from the third earlier attempt on, as the plays do. It is the average course over the 13 players' repeats: a player who learns a map faster or slower than that is not
# told apart, and the later entries have NOT been graded as such (only the next attempt has).
def next_attempts(pred, earlier, count=3, A=None):
    A = A or ATTEMPTS; n = len(earlier); binof = lambda k: 0 if k == 0 else 1 if k == 1 else 2 if k == 2 else 3 if k <= 5 else 4; first = with_attempts(pred, earlier, A); out = []
    for j in range(int(count)):
        e = dict(attempt=j + 1, earlier_attempts=n + j)
        for m in ('accuracy', 'misses', 'ur'):
            v = first[m] + A[m]['steps'][binof(n + j)] - A[m]['steps'][binof(n)]; e[m] = float(min(v, 100.0)) if m == 'accuracy' else float(max(v, 0.0))
        out.append(e)
    return out
LEARNING_PULL = 30.0   # plays: how hard a player's own size is pulled to 1 (as everyone) where the player has few repeats (fit-runner attempts_tests16.py, step 79)
def own_learning(plays, A=None):
    """A DESCRIPTION FOR A PLAYER'S PAGE, NOT PART OF ANY PREDICTION (iyc 2026-12-16 16:10): how much a repeat of a map is worth to this player against the average of the
    players. plays = the player's plays, each dict(earlier_attempts=<attempts at the same map and mods before it>, accuracy=, misses=, ur= of PLAYED LESS PREDICTED).
    Returns per measure one size: 1 = a repeat is worth to this player what it is worth on average, 2 = twice that. Step 79 graded it as a predictor against the pooled
    steps and it did not earn a place (accuracy p 0.21, 6 of 13 players): the map's own offset already carries it. On the list to check again with more players."""
    A = A or ATTEMPTS; binof = lambda k: 0 if k == 0 else 1 if k == 1 else 2 if k == 2 else 3 if k <= 5 else 4; out = {'plays_with_an_earlier_attempt': sum(1 for p in plays if p['earlier_attempts'] > 0)}
    for m in ('accuracy', 'misses', 'ur'):
        st = A[m]['steps']; first = [p[m] for p in plays if p['earlier_attempts'] == 0]; base = sum(first) / len(first) if first else 0.0; rep = [p for p in plays if p['earlier_attempts'] > 0]
        lam = LEARNING_PULL * sum(v * v for v in st[1:]) / len(st[1:]); sxy = sum(st[binof(p['earlier_attempts'])] * (p[m] - base) for p in rep); sxx = sum(st[binof(p['earlier_attempts'])] ** 2 for p in rep); out[m] = float((sxy + lam) / (sxx + lam))
    return out

# ---------------------------------------------------------------- the player's shape (a description)
# shape16.py - core draft for fit v16: THE PLAYER'S SHAPE, a description for a player's page (iyc 2026-12-15 15:59: "the player's shape for a player's page in the fit v16
# release is misses made over expected per board, under the level that moves with time"). It feeds no score, no level and no prediction.
# 
#     player_shape(plays, S)
# 
# plays = the player's plays as the core keeps them: dict(read=<the map's reading>, y=<missed, per note>, ts=<when it was played>). S = predict16.settings(rel, B).
# PER BOARD (the seven skill boards of the reading's claims: Aim, Cursor control, Speed, Streams, Spaced streams, Finger control, Reading): the misses the player made on the
# notes the board claims over the misses expected there, each note counted by the board's share of it. 1 = as the player's level says; over 1 = the player misses more on
# this board's notes than the level says (a weak side), under 1 = fewer (a strong side).
# THE LEVEL THAT MOVES WITH TIME: the plays are taken in the order played, BLOCK plays at a time, and each block gets the level that fits its own misses (pulled to the
# player's level over all plays where a block has few misses). So getting better over the months does not show up as a shape: only what is uneven between the boards does.
# The recent plays count more (half every predict16.HALF_LIFE plays, as everywhere in the prediction call), and a board with few expected misses stays near 1 (pulled by
# KAPPA expected misses, the number the shape was tested with at step 59). Returns per board: shape, misses made, misses expected, and the plays and notes it rests on.
SHAPE_KAPPA = 20.0; SHAPE_BLOCK = 100
def player_shape(plays, S):
    plays = sorted(plays, key=lambda p: float(p.get('ts') or 0.0)); n = len(plays); boards = list(plays[0]['read']['boards']) if n else []; made = np.zeros(len(boards)); exp_ = np.zeros(len(boards)); notes = np.zeros(len(boards))
    if not n: return {}
    eta = [np.asarray(p['read']['eta'][S['kind']], float) for p in plays]; ys = [np.asarray(p['y'], float) for p in plays]; one = lambda k: np.ones((k, 1))
    yall = np.concatenate(ys); eall = np.concatenate(eta); c_all = float(_logit_fit(yall, eall, one(len(yall)), np.zeros(1))[0])
    for a in range(0, n, SHAPE_BLOCK):
        b = min(a + SHAPE_BLOCK, n) if n - (a + SHAPE_BLOCK) >= SHAPE_BLOCK // 2 else n; yb = np.concatenate(ys[a:b]); eb = np.concatenate(eta[a:b]); c = c_all + float(_logit_fit(yb, eb + c_all, one(len(yb)), np.full(1, KAPPA_M))[0])
        for i in range(a, b):
            w = 0.5 ** ((n - 1 - i) / HALF_LIFE); C = np.asarray(plays[i]['read']['claim_miss'], float); p = _sig(eta[i] + c); made += w * (ys[i][:, None] * C).sum(0); exp_ += w * (p[:, None] * C).sum(0); notes += w * C.sum(0)
        if b == n: break
    return {bd: dict(shape=float((made[q] + SHAPE_KAPPA) / (exp_[q] + SHAPE_KAPPA)), misses_made=float(made[q]), misses_expected=float(exp_[q]), notes_claimed=float(notes[q])) for q, bd in enumerate(boards)}
