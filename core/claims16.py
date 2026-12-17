"""claims16.py - core draft for fit v16 (core 1.0.23 in the making; not part of the live core): the FIT-BUILT claims (iyc 2026-12-15 16:12, 22:06), beside today's.
A board's fit-built score on a note = the sum of the board's inputs x their weights in the ruler, less that sum's average over the fit's notes, never below 0
(fit-runner export_claims16.py holds which input belongs to which board and the averages). As today's claims do, the stamina term goes to Streams and the low approach
rate term to Reading, and on the timing side a limit claims for its board from where it starts at level 0. The shares are made the way today's are: a miss claim is the
board's share of all the boards' scores on the note (Slider tech's score counts in the total and claims no misses, as today); a timing claim is the board's score over
all the boards' scores plus nobody's share. Speed and Streams are NOT re-split by depth in the chain: the fit's own inputs say which is which.
'after' is the part of a note's score that comes from being right after a slider, as a share the same way (iyc 22:10: it goes to Reading, where it is counted above, and
to Slider tech; the Slider tech side is not used by the scoring yet)."""
import numpy as np
def fitted_claims(MT, TT, T16, CL, skills, nobody, limit_soft, limit_ref):
    """MT, TT: table_read.miss_table and timing_table of one map; CL: claims-fitted.json; skills: the boards the claims are stacked for, in order; nobody: the timing claims' nobody's share. Returns dict(claim_miss, claim_timing, after_miss, after_timing)"""
    BO = CL['boards']; C = MT['ctx']; hf = MT['head'].astype(float); n = C['n']; out = {}
    def scores(names, X, wv, CLr):
        X = np.asarray(X, np.float64); F = {}
        for b in BO:
            js = [j for j, nm in enumerate(names) if CLr['board_of'].get(nm) == b]; F[b] = np.clip((X[:, js] * wv[:, js]).sum(1) - CLr['mean'][b], 0, None) if js else np.zeros(n)
        ja = [j for j, nm in enumerate(names) if nm in set(CLr['after_slider']['names'])]; A = np.clip((X[:, ja] * wv[:, ja]).sum(1) - CLr['after_slider']['mean'], 0, None) if ja else np.zeros(n); return F, A
    Rm = T16['miss']; wm = np.tile(np.array(Rm['w'], np.float64), (n, 1)); Fm, Am = scores(Rm['names'], MT['X'], wm, CL['miss'])
    Fm['Streams'] = Fm['Streams'] + np.clip(C['TERM']['stamina'] * Rm['sizes'].get('stamina', 0.0), 0, None); Fm['Reading'] = Fm['Reading'] + np.clip(C['TERM']['lowar'] * Rm['sizes'].get('lowar', 0.0), 0, None)
    tot = sum(Fm.values()); ok = tot > 0; d = np.where(ok, tot, 1.0); out['claim_miss'] = np.stack([np.where(ok, Fm[b] / d, 0.0) for b in skills], 1).astype(np.float32); out['after_miss'] = np.where(ok, np.minimum(Am, tot) / d, 0.0).astype(np.float32)
    Rt = T16['timing']; wt = np.array(Rt['w'], np.float64)[None, :] + hf[:, None] * np.array(Rt['wh'], np.float64)[None, :]; Ft, At = scores(Rt['names'], TT['X'], wt, CL['timing']); sz = Rt['sizes']; tsz = lambda tm: C['TERM'][tm] * (sz.get(tm, 0.0) + hf * sz.get('h:' + tm, 0.0))
    Ft['Streams'] = Ft['Streams'] + np.clip(tsz('stamina'), 0, None); Ft['Reading'] = Ft['Reading'] + np.clip(tsz('lowar'), 0, None); r10 = TT['r10'].astype(np.float64)
    for nm, bd in (('stream limit', 'Speed'), ('burst limit', 'Speed'), ('jump limit', 'Aim')):
        if nm in TT['limit_kinds']: Ft[bd] = Ft[bd] + np.clip(TT['limit_weights'][nm] * TT['limit_kinds'][nm], 0, None) * limit_soft * np.logaddexp(0, (r10 - limit_ref[nm]) / limit_soft)
    gt = sum(Ft[b] for b in skills); out['claim_timing'] = np.stack([Ft[b] / (gt + nobody) for b in skills], 1).astype(np.float32); out['after_timing'] = (np.minimum(At, gt) / (gt + nobody)).astype(np.float32); return out
