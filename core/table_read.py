"""table_read.py - core draft for fit v16 (core 1.0.23 in the making; not part of the live core): one map read as fit v16's one input table.
miss_table gives every circle and slider head of a map the miss ruler's 127 inputs BY NAME, in the fit's own form, read clean (nothing missed, no tail dropped, the timing
before at its average), and the miss reading from the weights fit-runner export_release.py wrote by name. Uses the live core's own pieces (inputs.piece_frame,
inputs.standard_inputs, rulers.overlap, rulers.added_timing_inputs) for everything core 1.0.22 already makes, and table_inputs.py for what it does not.
Checked note for note against the fit's pieces by fit-runner check_table.py."""
import numpy as np
import table_inputs as TI
L1 = lambda x: np.log1p(np.clip(np.nan_to_num(np.asarray(x, np.float64)), 0, None))
def fit_rel(base, T16):
    """the release's rulers with the averages and spreads of fit v16's pieces put in (what inputs.standard_inputs measures from)"""
    ms = T16['measured_from']['miss']['stats']; ts = T16['measured_from']['timing']['stats']; rel = dict(base)
    rel['miss_new_inputs'] = {n_: dict(mean=float(ms['inputs'][n_][0]), sd=float(ms['inputs'][n_][1] or 1.0)) for n_ in base['miss_new_inputs']}
    rel['timing_new_inputs'] = {n_: dict(mean=float(ts['inputs'][n_][0]), sd=float(ts['inputs'][n_][1] or 1.0)) for n_ in base['timing_new_inputs']}
    rel['inner'] = {k_: [float(v[0]), float(v[1] or 1.0)] for k_, v in ms['skills'].items()}; fc = dict(base['finger_control']); fc['miss'] = dict(mean=float(ms['fc'][0]), sd=float(ms['fc'][1])); fc['timing'] = dict(mean=float(ts['fc'][0]), sd=float(ts['fc'][1])); rel['finger_control'] = fc; return rel
def miss_table(map_result, skills_result, base, T16, bodies, tempo, IN, RU):
    """returns dict(note_idx, names (127), X (n x 127, the fit's form, clean), eta (the miss reading without a level), head, terms). base = the live release's rulers (the list of skill inputs); T16 = rulers-table.json; IN, RU = the core's inputs and rulers modules"""
    rel = fit_rel(base, T16); R = T16['miss']; names = R['names']; MS = T16['measured_from']['miss']
    feats = {r['note_idx']: r for r in map_result['notes'] if r['obj_type'] < 2}; sk = sorted(skills_result['notes'], key=lambda r: r['note_idx']); n = len(sk); idx = [int(r['note_idx']) for r in sk]; mods = map_result['key'][1]
    col = lambda c: np.array([np.nan if r.get(c) is None else r[c] for r in sk], dtype=np.float64); fcol = lambda c, typ=np.float64: np.array([np.nan if feats[i].get(c) is None else feats[i][c] for i in idx], dtype=typ)
    IN_LOG, IN_RAW = rel['inputs']['in_log'], rel['inputs']['in_raw']; NIN = IN_LOG + IN_RAW; iac = IN_LOG.index('ac_score'); jfc = IN_LOG.index('fc_score')
    frame = IN.piece_frame(map_result, skills_result); NEWM, NEWT, EX = IN.standard_inputs(frame, rel); Nm = NEWM.astype(np.float64)
    ss = col('split_share').astype(np.float32); ac = col('ac_score').astype(np.float32); ac_keep = ((1 - ss) * ac).astype(np.float32); ss_ac = (ss * ac).astype(np.float32)
    far, adj = RU.overlap(fcol('x_px', np.float32).astype(float), fcol('y_px', np.float32).astype(float), fcol('appear_real_ms'), fcol('t_exact_real_ms'), fcol('radius_px', np.float32).astype(float))
    head = fcol('obj_type') == 1; od = fcol('od_eff', np.float32).astype(float); vis = fcol('vis_ms', np.float32).astype(float); m_hd = np.nan_to_num(fcol('m_hd'))
    Z = np.c_[L1(np.column_stack([col(c) for c in IN_LOG])), np.column_stack([col(c) for c in IN_RAW])]; Z[:, iac] = L1(ac_keep); Z[:, jfc] = EX['fc_miss']; stl = col('st_length'); acl = Z[:, iac].copy()
    V = {n_: Z[:, j] for j, n_ in enumerate(NIN)}; V['miss piece column 21'] = V['miss piece column 22'] = V['miss piece column 23'] = np.zeros(n); V['miss piece column 24'] = L1(ss_ac)
    for j, n_ in enumerate(base['miss_new_inputs']): V[n_] = Nm[:, j]
    V['visible time, fast side'] = np.clip((600.0 - vis) / 150.0, 0.0, 2.0); CS = MS['stats']['carry']
    for q, (n_, st) in enumerate(zip([x for x in names if x.startswith('miss carry-over') or x.startswith('timing before')], CS.values())): V[n_] = np.full(n, (0.0 - st[0]) / st[1] if q < 6 else 0.0)   # the six miss carry-over inputs clean (nothing missed before), the five timing-before inputs at their average
    gx = fcol('gap_prev_ms'); gx = np.where(np.isfinite(gx) & (gx > 0), gx, 1000.0); dist = EX['dist'].astype(np.float64); ln = EX['ln'].astype(np.float64); r10 = EX['r10'].astype(np.float64)
    V['jump distance (log)'] = np.log1p(np.clip(dist, 0, None)); V['time since the note before (log)'] = np.log(np.clip(gx, 50.0, 1500.0) / 200.0)
    on = TI.notes_on_note(map_result, bodies); OV = TI.overlap_by_kind(np.array([on.get(i, 0.0) for i in idx]), np.where(np.nan_to_num(stl) > 0, 1.0, 0.0), dist)   # the kind of note as the fit's overlap pieces have it: a run where the chain length is above 0, close under 2 circle diameters
    for t_, n_ in enumerate(TI.OVERLAP_NAMES): V[n_] = OV[:, t_]
    tre = fcol('t_real_ms'); rate = float((map_result.get('map') or {}).get('rate') or 1.0); beats = np.full(n, np.nan); gpv = fcol('gap_prev_ms')
    if tempo and tempo[1]: bl = np.array(tempo[1], np.float64)[np.maximum(0, np.searchsorted(np.array(tempo[0], np.float64), tre * rate, 'right') - 1)]; beats = gpv * rate / bl
    beats = beats.astype(np.float32).astype(np.float64); fg0, fr10, fln, fok = TI.note_facts(tre); fbeats = np.full(n, np.nan)
    if tempo and tempo[1]: fbeats = np.where(fok, np.where(fok, fg0, 1.0) * rate / bl, np.nan)
    fbeats = fbeats.astype(np.float32).astype(np.float64)   # the fit keeps the gap in beats in 32-bit: a note exactly on the line between on and off the grid must fall the same way
    VA, MASK = RU.added_timing_inputs(fr10, fln, dist, fbeats)   # the miss ruler's three rhythm inputs are the table's: made from the fit's note facts (the gap from the notes' times as played), not from the timing pieces' tap rate and run length
    for n_ in VA: V[n_] = np.nan_to_num(np.asarray(VA[n_], np.float64))
    V['timing error 51 to 200 notes back'] = V['timing error 201 and more notes back'] = np.zeros(n)   # none back: the average
    V['the 300 window (log)'] = np.log(np.clip(80.0 - 6.0 * od, 5.0, 80.0)) - float(MS['table']['measured_from']['log_300_window']); V[TI.GAP_NAME] = TI.gap_longer(np.r_[np.nan, np.diff(tre)]).astype(np.float64)
    heads, SV = TI.slider_own(frame, feats); SI = TI.slider_inputs(idx, heads, SV, MS['slider_inputs']['measured_from'])
    for q, n_ in enumerate(TI.SLIDER_NAMES): V[n_] = SI[:, q].astype(np.float64)
    V[TI.FLASHLIGHT] = TI.flashlight(mods, n).astype(np.float64)
    miss = [n_ for n_ in names if n_ not in V]
    if miss: raise ValueError('the table reading has no arithmetic for these miss inputs: %r' % miss)
    X = np.column_stack([V[n_] for n_ in names]); w = np.array(R['w'], np.float64); w0 = w.copy()
    for n_ in ('miss piece column 21', 'miss piece column 22', 'miss piece column 23'): w0[names.index(n_)] = 0.0
    TERM = {'hd_on': (m_hd > 0).astype(float), 'stamina': (L1(col('sp_score')) - rel['sp_mid']) * stl, 'lowar': (np.clip(vis, 550, 900) - 550) / 150, 'ov_far': far.astype(float), 'ov_adj': adj.astype(float)}
    eta = X @ w0 + stl * R['stl'] + acl * R['acl']
    for tm, sz in R['sizes'].items(): eta = eta + TERM[tm] * sz
    return dict(note_idx=idx, names=names, X=X.astype(np.float32), eta=eta.astype(np.float32), head=head, terms={k_: v.astype(np.float32) for k_, v in TERM.items()}, ln=ln, dist=dist, r10=r10, beats=beats, V=V, ctx=dict(rel=rel, Z=Z, EX=EX, NEWT=NEWT, od=od, ss_ac=ss_ac, stl=stl, acl=acl, TERM=TERM, vis=vis, MASK_core=RU.added_timing_inputs(r10, ln, dist, beats), n=n))
def timing_table(MT, base, T16):
    """the timing ruler's 130 places BY NAME for the same notes, from miss_table's result (MT): the inputs both rulers read are the miss ruler's own numbers; the timing
    ruler's own places are made as core 1.0.22 makes them (the three rhythm inputs from the timing pieces' tap rate and run length, the two slider-head-only inputs measured
    from the slider-head average, the 12 carry-over inputs clean). The three limits are kept apart (where they start depends on the level): their places hold 0 here and
    'limit_kinds' says which notes each applies to. Returns dict(names, X (n x 130), snc (the timing reading before limits, carry by tap rate and the window's bound), ...)"""
    C = MT['ctx']; rel = C['rel']; R = T16['timing']; names = R['names']; TS = T16['measured_from']['timing']; n = C['n']; head = MT['head']; hf = head.astype(float); EX = C['EX']; V = dict(MT['V'])
    NIN = rel['inputs']['in_log'] + rel['inputs']['in_raw']; jfc = rel['inputs']['in_log'].index('fc_score'); Zt = C['Z'].copy(); Zt[:, jfc] = EX['fc_timing']
    for n_ in ('aim_effort_full', 'aim_run_full', 'ss_run', 'rd_score'): V[n_ + ' (as the miss ruler has it)'] = MT['V'][n_]
    for j, n_ in enumerate(NIN): V[n_] = Zt[:, j]
    V['ss_ac'] = MT['V']['miss piece column 24']; V['the hit window (log)'] = np.log(80.0 - 6.0 * C['od']); V['misses carried 1'] = V['misses carried 2'] = V['misses carried 3'] = np.zeros(n)
    Nt = C['NEWT'].astype(np.float64)
    for j, n_ in enumerate(base['timing_new_inputs']): V[n_] = Nt[:, j]
    for n_, st in (TS['changes'].get('head_only_timing') or {}).items(): V[n_] = np.where(head, (V[n_] - st['mean_on_slider_heads_of_the_old_column']) / st['spread'], 0.0)
    VAc, MASK = C['MASK_core']
    for n_ in VAc: V[n_] = np.nan_to_num(np.asarray(VAc[n_], np.float64))
    for n_ in MASK: V[n_] = np.zeros(n)
    V['speed knee, fast side'] = V['speed knee, slow side (tapped notes)'] = np.zeros(n); CS = TS['stats']['carry']
    for n_, st in zip([x for x in names if x.startswith('timing carry-over')], CS.values()): V[n_] = np.full(n, (0.0 - st[0]) / st[1])
    miss = [n_ for n_ in names if n_ not in V]
    if miss: raise ValueError('the table reading has no arithmetic for these timing inputs: %r' % miss)
    X = np.column_stack([V[n_] for n_ in names]); w = np.array(R['w'], np.float64); wh = np.array(R['wh'], np.float64)
    for n_ in ('misses carried 1', 'misses carried 2', 'misses carried 3', 'miss piece column 22', 'miss piece column 23'):
        if n_ in names: w[names.index(n_)] = 0.0; wh[names.index(n_)] = 0.0
    snc = X @ w + hf * (X @ wh) + C['stl'] * R['stl'] + C['acl'] * R['acl'] + hf * R['head']
    KM = R.get('kind') or {}; run = EX['ln'].astype(float) >= 0.807; cl = EX['dist'].astype(float) < 2
    if KM: snc = snc + np.where(head, 0.0, np.where(run & cl, KM['close runs'], np.where(run, KM['spaced runs'], np.where(~cl, KM['jumps'], 0.0))))
    for tm, sz in R['sizes'].items(): snc = snc + (C['TERM'][tm[2:]] * hf if tm.startswith('h:') else C['TERM'][tm]) * sz
    return dict(note_idx=MT['note_idx'], names=names, X=X.astype(np.float32), snc=snc.astype(np.float32), head=head, limit_kinds={k_: np.asarray(v, bool) for k_, v in MASK.items()}, limit_weights={k_: (w[names.index(k_)] + hf * wh[names.index(k_)]).astype(np.float32) for k_ in MASK}, r10=EX['r10'].astype(np.float32), ln=EX['ln'].astype(np.float32), dist=EX['dist'].astype(np.float32))
def slider_table(map_result, skills_result, MT, T16, IN, RU, client_stable=False):
    """the two slider marks rulers of fit v16 for one map's sliders, read clean (the head hit as a 300, nothing missed and no tail dropped before): the ruler's own inputs
    (rulers.read_sliders' arithmetic, ball speed out, visible time in) and the miss table's inputs of the slider's head note (MT, from miss_table). Returns dict(note_idx,
    names per ruler, X per ruler (the values before they are measured from the average), tail_eta, tick_eta, ticks)"""
    frame = IN.piece_frame(map_result, skills_result); feats = {r['note_idx']: r for r in map_result['notes'] if r['obj_type'] < 2}; sel = frame.obj_type.values == 1; f = frame[sel]; n = len(f); idx = [int(i) for i in f.note_idx.values]; mods = map_result['key'][1]
    if n == 0: return dict(note_idx=[], tail_eta=np.zeros(0), tick_eta=np.zeros(0), ticks=np.zeros(0), X={}, names={})
    full = [feats[i] for i in frame.note_idx.values]; far, adj = RU.overlap([float(np.float32(r['x_px'])) for r in full], [float(np.float32(r['y_px'])) for r in full], [r['appear_real_ms'] for r in full], [r['t_exact_real_ms'] for r in full], [float(np.float32(r['radius_px'])) for r in full])
    g = lambda c: f[c].values.astype(float); n_check = np.array([feats[i]['n_check'] for i in idx], float); ball_len = np.array([np.float32(feats[i]['ball_len_r']) for i in idx], float); dur = np.array([float(np.sum(np.array(feats[i]['seg_dt_s'], np.float32))) for i in idx])
    nxt = np.clip(g('gap_next_ms') - 1000 * dur, 1, 5000); z = np.zeros(n); flag = lambda m: np.full(n, float(m in mods)); lz = g('sl_lazy_rps'); hold = g('sl_hold'); aft = g('sl_after_ms'); arr = np.log1p(g('sl_arrive'))
    vis = np.array([np.nan if feats[i].get('vis_ms') is None else np.float32(feats[i]['vis_ms']) for i in idx], float); vis = np.clip(np.where(np.isfinite(vis), vis, 600.0), 150.0, 1800.0)
    F = {'slider tech score (log)': np.log1p(g('sl_score')), 'path length (log radii)': np.log(np.clip(ball_len, 0.05, None)), 'duration (log s)': np.log(np.clip(dur, 0.01, None)), 'has ticks or repeats': (n_check > 1).astype(float), 'ticks and repeats (log)': np.log(np.clip(n_check, 1, None)),
         'slider speed change': np.nan_to_num(g('p_rd_svc')), 'head: aim effort': g('aim_effort'), 'head: spaced streams': g('ss_score'), 'head: speed': g('sp_score'), 'head: stream-like': g('st_member'), 'head: finger control': g('fc_score'), 'head: reading': g('rd_score'), 'head: aim control': g('ac_score'),
         'gap before the head (log ms)': np.log(np.clip(np.nan_to_num(g('gap_prev_ms')), 10, 5000)), 'time from the tail to the next note (log ms)': np.log(nxt), 'move out: aim exit': g('aim_exit'), 'move out: leaving speed': np.nan_to_num(g('p_exit_lvn')), 'circle size (radius px)': g('radius_px'),
         'HD': flag('HD'), 'FL': flag('FL'), 'osu!stable': np.full(n, float(client_stable)), 'cover further back': far[sel].astype(float), 'cover just before': adj[sel].astype(float), 'least travel speed (log)': np.log1p(lz), 'least travel (log radii)': np.log1p(g('sl_lazy_r')),
         'ticks and repeats needing travel (log)': np.log1p(g('sl_lazy_n')), 'tail travel (log radii)': np.log1p(g('sl_tail_r')), 'hold': hold, 'arrival speed (log)': arr, 'hold: arrival speed (log)': hold * arr, 'hold: stream-like head': hold * g('st_member'), 'hold: head speed': hold * g('sp_score'),
         'next note within 120 ms of the end': (aft < 120).astype(float), 'next note: closeness under 120 ms': np.clip((120 - aft) / 120, 0, 1), 'visible time (log)': np.log(vis / 600.0)}
    pos = {int(i): q for q, i in enumerate(MT['note_idx'])}; hp = np.array([pos[i] for i in idx]); out = dict(note_idx=idx, ticks=n_check - 1, X={}, names={})
    for which, key in (('tails', 'tail_eta'), ('ticks', 'tick_eta')):
        R = T16['sliders'][which]; cols = []
        for nm in R['names']:
            if nm.startswith('table: '): cols.append(np.asarray(MT['V'][nm[7:]], np.float64)[hp])
            elif nm.startswith('head: missed') or nm in ('head: 100', 'head: 50') or nm.startswith('carry:'): cols.append(z)
            else: cols.append(np.nan_to_num(np.asarray(F[nm], np.float64)))
        X = np.column_stack(cols); out['X'][which] = X.astype(np.float32); out['names'][which] = list(R['names']); sd = np.array(R['sd'], np.float64); out[key] = (np.where(sd > 0, (X - np.array(R['mean'])) / np.where(sd > 0, sd, 1.0), 0.0)) @ np.array(R['weights'])   # an input with no spread in the fit (the same on every slider) adds nothing
    return out
