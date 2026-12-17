"""table_inputs.py - core draft for fit v16 (core 1.0.23 in the making; not part of the live core): the inputs of fit v16's one input table that core 1.0.22 does not make.
Each is the fit's own arithmetic (fit-runner: screen_new_inputs.map_inputs and add_overlap_pieces.py for the overlap, build_table.new_columns for the gaps,
build_release.py for the slider before and Flashlight), so a note reads here as it did in the fit. Checked note for note against the fit's pieces by fit-runner check_table.py."""
import numpy as np
OFFS = np.arange(-24, 49)
KINDS = ['close single or double', 'jump', 'close stream', 'spaced stream']
OVERLAP_NAMES = ['notes on the note at the hit (up to 2), %s' % t for t in KINDS]
GAP_NAME = 'gap longer than the last'
BEFORE_SLIDER = 'the note before is a slider'
FLASHLIGHT = 'Flashlight'
def slider_bodies(mapnotes, osu, mods, sett, rad):
    """the slider bodies of one map as played: {note_idx: points along the path every radius (at most 64), placed as the head is}"""
    key = mapnotes.map_key(osu, mods, sett); text = osu.decode('utf-8-sig', errors='replace').replace('\r\n', '\n').replace('\r', '\n'); P = mapnotes.prep(text, mapnotes.mods_dict(key[1], key[2])); out = {}
    for o in P['targets']:
        if o.get('kind') != 'slider': continue
        path = mapnotes.slider_path(o); Lp = float(path[2]); m = int(min(63, max(1, np.ceil(Lp / max(rad, 1.0)))))
        pts = np.array([mapnotes._path_at(path, Lp * q / m) for q in range(m + 1)], np.float64); pts += np.array([o['sx'], o['sy']], np.float64) - pts[0]; out[int(o['idx'])] = pts
    return out
def notes_on_note(map_result, bodies):
    """{note_idx: how many other visible notes sit under 1 circle diameter from the note when it is due (a slider by its whole body), counted up to 4}"""
    N = map_result['notes']
    if not N: return {}
    rad = float(map_result['map']['radius_px']); f = lambda k, d: np.array([d if r.get(k) is None else r.get(k) for r in N], np.float64); idx = [int(r['note_idx']) for r in N]
    P = np.flatnonzero(np.array([r.get('x_px') is not None and r.get('appear_real_ms') is not None for r in N])); out = {i: 0.0 for i in idx}
    if not len(P): return out
    x, y = f('x_px', 0.0)[P], f('y_px', 0.0)[P]; t, ta, te = f('t_exact_real_ms', 0.0)[P], f('appear_real_ms', 0.0)[P], f('end_real_ms', 0.0)[P]; n = len(P)
    B = [(bodies or {}).get(idx[p]) for p in P]; K = max([1] + [len(b) for b in B if b is not None]); SX = np.repeat(x[:, None], K, 1); SY = np.repeat(y[:, None], K, 1)
    for q, b in enumerate(B):
        if b is not None: SX[q, :len(b)] = b[:, 0]; SX[q, len(b):] = b[-1, 0]; SY[q, :len(b)] = b[:, 1]; SY[q, len(b):] = b[-1, 1]
    J = np.arange(n)[:, None] + OFFS[None, :]; valid = (J >= 0) & (J < n) & (OFFS[None, :] != 0); Jc = np.clip(J, 0, n - 1); dist = np.zeros(J.shape)
    for a in range(0, n, 128):
        b = slice(a, a + 128); dist[b] = np.sqrt(((SX[Jc[b]] - x[b, None, None]) ** 2 + (SY[Jc[b]] - y[b, None, None]) ** 2).min(2)) / (2.0 * rad)
    vis = valid & (ta[Jc] <= t[:, None]) & (te[Jc] >= t[:, None]); on = np.minimum((vis & (dist < 1.0)).sum(1), 4)
    for q, p in enumerate(P): out[idx[p]] = float(on[q])
    return out
def overlap_by_kind(on, ln, dist):
    """the four overlap inputs of the table: the count (up to 2) on the note's own kind, 0 on the other three. ln = the log of the run's length (a run from 0.807), dist = the distance from the note before in circle diameters"""
    run = np.asarray(ln, float) >= 0.807; close = np.asarray(dist, float) < 2.0; typ = np.where(run, np.where(close, 2, 3), np.where(close, 0, 1)); v = np.minimum(np.asarray(on, np.float32), 2.0)
    return np.column_stack([np.where(typ == t, v, 0.0) for t in range(4)]).astype(np.float32)
def gap_longer(gap_ms):
    """gap longer than the last: log(time since the note before / the gap before that) between 0 and log 2, 0 from 200 ms on, 0 where either gap is missing or over 1 s"""
    g0 = np.asarray(gap_ms, np.float64); g0 = np.where(np.isfinite(g0) & (g0 > 0), g0, np.inf); gp = np.r_[np.inf, g0[:-1]]; ok = (g0 <= 1000.0) & (gp <= 1000.0)
    rr = np.where(ok, np.log(np.where(ok, g0, 1.0) / np.where(ok, gp, 1.0)), 0.0); return (np.clip(rr, 0.0, float(np.log(2.0))) * (g0 < 200.0)).astype(np.float32)
def flashlight(mods, n):
    return np.full(n, 1.0 if 'FL' in (mods or '') else 0.0, np.float32)
OWNK = ['path length (log radii)', 'duration (log s)', 'has ticks or repeats', 'ticks and repeats (log)', 'time from the tail to the next note (log ms)', 'move out: leaving speed',
        'carry: the slider before dropped its tail', 'carry: share of tails dropped, sliders 2 to 5 back', 'carry: share of tails dropped, sliders 6 to 20 back', 'least travel speed (log)', 'least travel (log radii)',
        'ticks and repeats needing travel (log)', 'tail travel (log radii)', 'hold', 'hold: arrival speed (log)', 'hold: stream-like head', 'hold: head speed', 'next note within 120 ms of the end', 'next note: closeness under 120 ms']
SLIDER_NAMES = ['slider: ' + nm for nm in OWNK] + [BEFORE_SLIDER] + ['after a slider: ' + nm for nm in OWNK] + ['after a slider: it dropped its tail']
def slider_own(frame, feats):
    """the slider ruler's own inputs the table uses, one row for every slider of the map (rulers.read_sliders' arithmetic; ball speed is out of fit v16). Read clean: no tail dropped on the sliders before (the three carry inputs 0). Returns (note_idx of the heads, values in the order of OWNK)"""
    f = frame[frame.obj_type.values == 1]; n = len(f); idx = [int(i) for i in f.note_idx.values]
    if n == 0: return idx, np.zeros((0, len(OWNK)))
    g = lambda c: np.nan_to_num(f[c].values.astype(float)); n_check = np.array([feats[i]['n_check'] for i in idx], float); ball_len = np.array([np.float32(feats[i]['ball_len_r']) for i in idx], float); dur = np.array([float(np.sum(np.array(feats[i]['seg_dt_s'], np.float32))) for i in idx])
    nxt = np.clip(g('gap_next_ms') - 1000 * dur, 1, 5000); lz = g('sl_lazy_rps'); hold = g('sl_hold'); aft = g('sl_after_ms'); arr = np.log1p(g('sl_arrive')); z = np.zeros(n)
    F = {'path length (log radii)': np.log(np.clip(ball_len, 0.05, None)), 'duration (log s)': np.log(np.clip(dur, 0.01, None)), 'has ticks or repeats': (n_check > 1).astype(float), 'ticks and repeats (log)': np.log(np.clip(n_check, 1, None)),
         'time from the tail to the next note (log ms)': np.log(nxt), 'move out: leaving speed': g('p_exit_lvn'), 'carry: the slider before dropped its tail': z, 'carry: share of tails dropped, sliders 2 to 5 back': z, 'carry: share of tails dropped, sliders 6 to 20 back': z,
         'least travel speed (log)': np.log1p(lz), 'least travel (log radii)': np.log1p(g('sl_lazy_r')), 'ticks and repeats needing travel (log)': np.log1p(g('sl_lazy_n')), 'tail travel (log radii)': np.log1p(g('sl_tail_r')), 'hold': hold, 'hold: arrival speed (log)': hold * arr,
         'hold: stream-like head': hold * g('st_member'), 'hold: head speed': hold * g('sp_score'), 'next note within 120 ms of the end': (aft < 120).astype(float), 'next note: closeness under 120 ms': np.clip((120 - aft) / 120, 0, 1)}
    return idx, np.column_stack([np.nan_to_num(np.asarray(F[nm], np.float64)) for nm in OWNK])
def slider_inputs(note_idx, heads, V, measured_from):
    """the 40 slider inputs of the table for every note (circles and slider heads, in the order of note_idx): the slider's own inputs on its head, measured from the fit's
    average in spreads; on the note right after a slider (the next note number) a 1, the same numbers again, and the dropped tail read clean (0 less the fit's share of tails dropped). measured_from = the release's slider_inputs.measured_from"""
    mu = np.array(measured_from['average'], float); sd = np.array(measured_from['spread'], float); dmean = float(measured_from['share_of_tails_dropped']); K = len(OWNK); pos = {int(i): j for j, i in enumerate(note_idx)}; N = np.zeros((len(note_idx), 2 * K + 2), np.float32)
    Zs = ((np.asarray(V, float) - mu) / sd).astype(np.float32)
    for q, h in enumerate(heads):
        if int(h) in pos: N[pos[int(h)], :K] = Zs[q]
        else: continue
        j = pos.get(int(h) + 1)
        if j is not None: N[j, K] = 1.0; N[j, K + 1:2 * K + 1] = Zs[q]; N[j, 2 * K + 1] = np.float32(0.0 - dmean)
    return N
def note_facts(t_real_ms):
    """the fit's note facts for one map's circles and slider heads in note order (fit-runner note_facts.facts_of, the same arithmetic): the gap from the notes' times as
    played, the tap rate / 10 and the log of the run's length the table's rhythm inputs are made from. Returns (gap ms, r10, ln, ok)"""
    t = np.asarray(t_real_ms, np.float64); n = len(t); g0 = np.r_[np.inf, np.diff(t)]; g0 = np.where(np.isfinite(g0) & (g0 > 0), g0, np.inf); gp = np.r_[np.inf, g0[:-1]]; ok = np.isfinite(g0); ok[:1] = False; okp = np.r_[False, ok[:-1]] & ok
    rr = np.abs(np.log2(np.where(okp, g0 / np.where(okp, gp, 1.0), 1.0))); link = np.where(okp, 1.0 / (1.0 + (rr / 0.415) ** 4), 0.0).tolist(); C = [0.0] * n; c = 0.0
    for k_ in range(n): c = link[k_] * (c + 1.0); C[k_] = c
    return g0, np.clip(np.where(ok, 15000.0 / np.clip(g0, 33.0, 500.0), 30.0), 30, 450) / 10.0, np.log2(np.array(C) + 2.0) - 1.0, ok
