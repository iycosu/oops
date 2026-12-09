"""core/inputs.py - oO!ps scoring core, part 2c (first half): the inputs the rulers read, for one map under one mod combination.

    piece_frame(map_result, skills_result)  -> one map's notes as the table the builders read
    standard_inputs(frame, release)         -> (miss inputs, timing inputs, extra) standardized with the FIT's means and spreads (from the release)

Needs numpy only (table.py stands in for pandas). Made by build_rulers.py: the input builders of v8cols.py copied unchanged (they read one map's notes from memory here), the s23
aim-control memory of v13mt.py, and the standardizing rule of exq_prep.py. Nothing is sized on the map: every mean and spread comes from the release."""

import itertools, numpy as np, table as pd
FRAME = None; L1 = lambda v: np.log1p(np.clip(np.nan_to_num(np.asarray(v, float)), 0, None)); J = None; gx = None
def init(gid):
    global J, gx
    J = gid >= 0; gx = np.where(J, gid, 0)
def standard(cols, stats=False):
    C = np.zeros((len(J), len(cols)), np.float32); st = []
    for j, c in enumerate(cols): c = np.nan_to_num(np.asarray(c, float)); m_ = float(c[J].mean()); s_ = float(c[J].std()) or 1.0; C[:, j] = np.where(J, (c - m_) / s_, 0.0); st.append((m_, s_))
    return (C, st) if stats else C
# ---- the columns ----
def load(cols): return FRAME[cols]
def fr(x): return np.nan_to_num(np.asarray(x, np.float32))[gx]
class T:
    """the stored pieces needed to rebuild a memory or a chain at another setting (as in v8screen2.py, which checked that the rebuild at the current settings reproduces the stored scores)"""
    def __init__(s, extra=()):
        G = load(['ver', 'gap_prev_ms', 'gap_next_ms', 't_real_ms', 'split_share', 'split_w'] + list(extra)); s.G = G; s.n = len(G); ver = G.ver.values; s.first = np.r_[True, ver[1:] != ver[:-1]]; s.last = np.r_[s.first[1:], True]
        s.gp = G.gap_prev_ms.values.astype(float); s.gn = G.gap_next_ms.values.astype(float); t = np.nan_to_num(G.t_real_ms.values.astype(float)); s.dtp = np.r_[0.0, np.maximum(0.0, np.diff(t))] / 1000.0; s.share = s.v('split_share'); s.w0 = s.v('split_w')
    def v(s, c): return np.nan_to_num(s.G[c].values.astype(float))
    def memory(s, x, keep, half, include):
        f = np.minimum(keep, 0.5 ** (s.dtp / half)); f[s.first] = 0.0; fl = f.tolist(); xl = (x * (1 - keep)).tolist(); out = [0.0] * s.n; R = 0.0
        if include:
            for k in range(s.n): R = fl[k] * R + xl[k]; out[k] = R
        else:
            for k in range(s.n): b = fl[k] * R / keep; out[k] = b; R = b * keep + xl[k]
        return np.array(out)
    def chain(s, ms, pw):
        gp = s.gp; link = np.where(np.isfinite(gp) & (gp > 0), 1.0 / (1.0 + (np.where(gp > 0, gp, 1.0) / ms) ** pw), 0.0); link[s.first] = 0.0; ll_ = link.tolist(); C = [0.0] * s.n; c = 0.0
        for k in range(s.n): c = ll_[k] * (c + 1.0); C[k] = c
        nxt = np.r_[link[1:], 0.0]; nxt[s.last] = 0.0; return link, nxt, np.array(C)
    def gate(s, G_, S_): g = np.where(np.isfinite(s.gn), 1.0 / (1.0 + np.exp(np.clip((s.gn - G_) / S_, -50, 50))), 0.0); g[s.last] = 0.0; return g
SK = {'aim': 'aim_effort', 'aim control': 'ac_score', 'speed': 'sp_score', 'streams': 'st_score', 'spaced streams': 'ss_score', 'finger control': 'fc_score', 'reading': 'rd_score', 'slider tech': 'sl_score'}
def skills():
    G = load(list(SK.values()) + ['obj_type']); Zs = {k: L1(G[c].values)[gx] for k, c in SK.items()}; Zs = {k: np.where(J, (v - v[J].mean()) / (v[J].std() or 1), 0.0).astype(np.float32) for k, v in Zs.items()}; return Zs, fr(G.obj_type.values == 1)
def g_reading():
    G = load(['rd_score', 'vis_ms', 'rd_clutter_appear', 'rd_surprise', 'on_screen', 'p_rd_surp2', 'rd_lead_s', 'rd_distractor', 'rd_order', 'p_rd_svc', 'p_rd_rsurp']); a = lambda c: fr(G[c].values); vis = np.clip(np.where(np.isfinite(G.vis_ms.values), G.vis_ms.values, 600.0).astype(float), 50, None)[gx]; ca = a('rd_clutter_appear'); s1 = np.log2(1 + a('rd_surprise'))
    return {'the finished score, re-weighted': L1(a('rd_score')), 'clutter when the note appears': np.log(1 + ca), 'clutter at the hit': np.log(1 + a('on_screen')), 'surprise': s1, 'surprise x crowding': s1 * np.log2(1 + ca), 'surprise against two back': np.log2(1 + a('p_rd_surp2')),
            'lead time': a('rd_lead_s'), 'visible time (log)': np.log(vis / 600), 'distractor': a('rd_distractor'), 'order': a('rd_order'), 'slider speed change (now 0)': a('p_rd_svc'), 'rhythm surprise (now 0)': a('p_rd_rsurp')}
def g_fc():
    G = load(['fc_score', 'p_fcm_sync', 'p_fcm_mix', 'p_fcm_trip', 'p_fcm_chg', 'p_fcm_steady']); a = lambda c: fr(G[c].values)
    return {'the finished score, re-weighted': L1(a('fc_score')), 'syncopation': a('p_fcm_sync'), 'straight/triplet mix': a('p_fcm_mix'), 'triplet gap': a('p_fcm_trip'), 'rhythm change': a('p_fcm_chg'), 'off-beat in a steady rhythm': a('p_fcm_steady')}
def g_streams():
    G = load(['st_score', 'st_member', 'st_chain', 'p_st_end', 'p_st_ang', 'p_st_flip', 'p_st_entry']); a = lambda c: fr(G[c].values); memb = a('st_member'); ch = a('st_chain'); Cc = ch * 8 / (ch + 8)
    return {'the finished score, re-weighted': L1(a('st_score')), 'chain membership': memb, 'capped chain length': memb * np.log2(1 + Cc), 'chain end': memb * a('p_st_end'), 'bend (now 0)': memb * a('p_st_ang'), 'zigzag (now 0)': memb * a('p_st_flip'), 'chain start (now 0)': memb * a('p_st_entry')}
def g_aim():
    G = load(['aim_effort', 'p_aim_ang', 'p_aim_accraw', 'p_aim_d', 'aim_exit_gate', 'p_exit_lvn', 'p_exit_turn']); a = lambda c: fr(G[c].values)
    return {'the finished score, re-weighted': L1(a('aim_effort')), 'turning back (angle squared)': a('p_aim_ang') ** 2, 'speed-up': np.minimum(1, a('p_aim_accraw')), 'distance (log)': np.log1p(a('p_aim_d')), 'exit: turn part': a('aim_exit_gate') * a('p_exit_lvn') * a('p_exit_turn')}
def g_aclong():
    t = T(['p_ac_chgraw', 'p_aim_d']); d = t.v('p_aim_d'); a_ = t.memory(np.minimum(2.0, t.v('p_ac_chgraw')), 0.95, 0.5, False) * np.where(t.first, 0.0, 1.0 / (1.0 + (d / 2.0) ** 4.0))
    return {'aim control, memory keep 0.95 (now 0.75)': fr(L1(a_ * (1 - t.share))), 'the same, on stream-like notes': fr(L1(a_ * t.share))}
def g_exit():
    t = T(['p_exit_lvn', 'p_exit_turn']); gt = t.gate(180, 15); return {'aim exit gate at 180 ms (now 210)': fr(gt), 'aim exit at 180 ms': fr(gt * t.v('p_exit_lvn') * (1 - 0.4 * t.v('p_exit_turn')))}
def g_chain():
    t = T(['ss_spacing']); link, nxt, C = t.chain(150, 4); cont = np.minimum(link, nxt); mem = np.maximum(link, nxt); Cc = np.where(C > 0, C * 8.0 / (C + 8.0), 0.0); rate = np.where(np.isfinite(t.gp) & (t.gp > 0), 1000.0 / np.maximum(25.0, t.gp), 0.0); sp = t.v('ss_spacing')
    return {'streams, chain gate power 4 (now 8)': fr(L1(mem * (1 + np.log2(1 + Cc) + 0.3 * link * (1 - nxt)))), 'chain length, power 4': fr(np.log2(1 + C)), 'spaced-stream chain, power 4': fr(L1(sp * cont)), 'spaced streams, power 4': fr(L1(sp * cont * (rate / 12) * t.w0))}
def g_aimrun():
    t = T(['aim_effort_full']); ef = t.v('aim_effort_full'); out = {}
    for keep, half, nm in ((0.98, 1.0, 'keep 0.98 (now 0.9)'), (0.9, 3.0, 'rest half-life 3 s (now 1 s)')):
        r = t.memory(ef, keep, half, True); out['aim run, ' + nm] = fr(L1(r * (1 - t.share))); out['aim run on all notes, ' + nm] = fr(L1(r)); out['spaced-stream run, ' + nm] = fr(L1(r * t.share))
    return out
def g_fcmem():
    t = T(['p_fc_sync', 'p_fc_mix', 'p_fc_trip', 'p_fc_chg']); return {'finger control, memory keep 0.95 (now 0.75)': fr(L1(t.memory(t.v('p_fc_sync') + 0.5 * t.v('p_fc_mix') + 0.5 * t.v('p_fc_trip') + 0.25 * t.v('p_fc_chg'), 0.95, 0.5, True)))}
def g_pairs(): Zs, _ = skills(); return {a + ' x ' + b: Zs[a] * Zs[b] for a, b in itertools.combinations(SK, 2)}
def g_head(): Zs, head = skills(); return dict({'slider head': head}, **{'slider head x ' + k: head * v for k, v in Zs.items()})
def g_rest(): G = load(['gap_prev_ms']); gp = np.nan_to_num(G.gap_prev_ms.values.astype(float), nan=5000.0)[gx]; return {'after a rest (log of the gap before the note, past 400 ms)': np.log2(np.clip(gp, 400, 8000) / 400), 'first note after a break of 2 s or more': (gp >= 2000).astype(float)}
def g_share(): G = load(['ver', 't_real_ms']); t = G.t_real_ms.values.astype(float); gb = pd.Series(t).groupby(G.ver.values); tf = gb.transform('min').values; tl = gb.transform('max').values; return {'share of the map played': ((t - tf) / np.maximum(tl - tf, 1.0))[gx]}
def g_mapskills(): G = load(['ver'] + list(SK.values())); return {'map average of ' + k: pd.Series(L1(G[c].values)).groupby(G.ver.values).transform('mean').values[gx] for k, c in SK.items()}
GROUPS = {'Reading: its pieces': g_reading, 'Finger control: its pieces, with off-beat in a steady rhythm': g_fc, 'Aim control: a longer memory beside the current one': g_aclong, 'Aim exit: a gate at 180 ms beside 210': g_exit, 'Chain gate: a softer gate beside the sharp one': g_chain,
          'Aim run: a longer memory and a longer rest beside the current': g_aimrun, 'Finger control: a longer memory beside the current one': g_fcmem, 'Streams: its pieces': g_streams, 'Aim: its pieces': g_aim, 'Pairs of skills (28)': g_pairs,
          'Slider heads: own weight and own skill weights': g_head, 'After a rest': g_rest, 'Share of the map played (fit only)': g_share, 'The map as a whole: map averages of the eight skills': g_mapskills, 'The map as a whole: the play\'s average on the ruler': None}
KEYS = dict(zip(['reading', 'fc', 'aclong', 'exit', 'chain', 'aimrun', 'fcmem', 'streams', 'aim', 'pairs', 'head', 'rest', 'share', 'mapskills', 'mapruler'], ['Reading: its pieces', 'Finger control: its pieces, with off-beat in a steady rhythm', 'Aim control: a longer memory beside the current one', 'Aim exit: a gate at 180 ms beside 210', 'Chain gate: a softer gate beside the sharp one',
          'Aim run: a longer memory and a longer rest beside the current', 'Finger control: a longer memory beside the current one', 'Streams: its pieces', 'Aim: its pieces', 'Pairs of skills (28)', 'Slider heads: own weight and own skill weights', 'After a rest', 'Share of the map played (fit only)', 'The map as a whole: map averages of the eight skills', 'The map as a whole: the play\'s average on the ruler']))

# sub-groups, only for looking closer at a group that failed (chosen after the fact: a pass here is a near miss to show iyc, not an adoption)
def sub(fn, pick): return lambda: {k: v for k, v in fn().items() if pick(k)}
SUBS = {'aimrun98': ('Aim run, near miss: only the longer memory (keep 0.98)', sub(g_aimrun, lambda k: '0.98' in k)), 'aimrun3s': ('Aim run, near miss: only the longer rest (3 s)', sub(g_aimrun, lambda k: '3 s' in k)),
        'streamslive': ('Streams, near miss: only the three pieces that count today', sub(g_streams, lambda k: 'now 0' not in k)), 'streamsnew': ('Streams, near miss: only the three pieces at 0 today', sub(g_streams, lambda k: 'now 0' in k)),
        'aimnoexit': ('Aim, near miss: its pieces without the exit', sub(g_aim, lambda k: 'exit' not in k)), 'fcnosteady': ('Finger control: its pieces WITHOUT off-beat in a steady rhythm', sub(g_fc, lambda k: 'steady' not in k)),
        'readingold': ('Reading: its pieces without the two at 0 today', sub(g_reading, lambda k: 'now 0' not in k))}
SUBS['readingnolead'] = ('Reading: its pieces without lead time', sub(g_reading, lambda k: 'lead time' not in k))   # into the timing side of fit v8 on iyc's word, 2026-11-23 17:51
SUBS['pairs2'] = ('Pairs: only aim x spaced streams and aim x reading', sub(g_pairs, lambda k: k in ('aim x spaced streams', 'aim x reading')))
SUBS['pairs5'] = ('Pairs: the five largest (aim x spaced streams, aim x reading, speed x streams, speed x spaced streams, aim control x reading)', sub(g_pairs, lambda k: k in ('aim x spaced streams', 'aim x reading', 'speed x streams', 'speed x spaced streams', 'aim control x reading')))
for _k, (_n, _f) in SUBS.items(): GROUPS[_n] = _f; KEYS[_k] = _n

# ---- bursts by rhythm (iyc, 2026-11-24 14:15-14:18): no time limit; a note stays in the burst as far as its gap matches the gap before it;
# a switch between 1/3 and 1/4 keeps half the link (h = log2(4/3)); length builds up as linked notes; rate = the note's own gap as 1/4-note BPM ----
_BURST = {}
def burst(h=0.415):
    if h not in _BURST:
        G = load(['ver', 'gap_prev_ms']); ver = G.ver.values; gp = G.gap_prev_ms.values.astype(float); n = len(G); first = np.r_[True, ver[1:] != ver[:-1]]; ok = np.isfinite(gp) & (gp > 0) & ~first; gprev = np.r_[np.nan, gp[:-1]]; okp = np.r_[False, ok[:-1]] & ok
        r = np.abs(np.log2(np.where(okp, gp / np.where(okp, gprev, 1.0), 1.0))); link = np.where(okp, 1.0 / (1.0 + (r / h) ** 4), 0.0); ll_ = link.tolist(); C = [0.0] * n; c = 0.0
        for k in range(n): c = ll_[k] * (c + 1.0); C[k] = c
        rate = np.where(ok, 15000.0 / np.clip(gp, 33.0, 500.0), 30.0); _BURST[h] = (rate[gx], np.log2(np.array(C) + 2.0)[gx] - 1.0)
    return _BURST[h]
def g_bpow(h=0.415): rate, ln = burst(h); lr = np.log(rate / 100.0); return {'burst rate (log)': lr, 'burst length (log2)': ln, 'rate (log) x length': (lr - lr.mean()) * (ln - ln.mean())}
def g_bexp(h=0.415): rate, ln = burst(h); x = rate / 100.0; return {'burst rate (per 100 BPM)': x, 'burst length (log2)': ln, 'rate x length': (x - x.mean()) * (ln - ln.mean())}
def g_bbend(h=0.415):
    rate, ln = burst(h); d = {'burst length (log2)': ln}
    for k in (160, 200, 240, 280): s_ = 10.0 * np.logaddexp(0, (rate - k) / 10.0) / 100.0; d['rate past %d BPM' % k] = s_; d['rate past %d BPM x length' % k] = s_ * (ln - ln.mean())
    return d
for _k, (_n, _f) in {'bpow': ('Bursts by rhythm: power (log rate, length, product)', g_bpow), 'bexp': ('Bursts by rhythm: steady climb (rate, length, product)', g_bexp), 'bbend': ('Bursts by rhythm: free bend (rate past 160, 200, 240, 280 BPM, each also x length)', g_bbend),
                     'bpowloose': ('Bursts by rhythm, looser link (65% kept at a 1/3-1/4 switch): power', lambda: g_bpow(0.485)), 'bpowtight': ('Bursts by rhythm, tighter link (35% kept): power', lambda: g_bpow(0.355)),
                     'bbendloose': ('Bursts by rhythm, looser link: free bend', lambda: g_bbend(0.485)), 'bbendtight': ('Bursts by rhythm, tighter link: free bend', lambda: g_bbend(0.355))}.items(): GROUPS[_n] = _f; KEYS[_k] = _n

# ---- the speed knee (2026-11-24): placeholders only; v10m.py / v10t.py write the real columns per fit (a position per player) ----
for _k, (_n, _f) in {'kneef': ('Speed knee: fast side', lambda: {'speed knee, fast side': burst(0.415)[0] / 100.0}), 'kneed': ('Speed knee: slow side', lambda: {'speed knee, slow side (tapped notes)': fr(load(['p_aim_d']).p_aim_d.values)})}.items(): GROUPS[_n] = _f; KEYS[_k] = _n

# ---- timing carry-over (2026-11-25): placeholders; v11t.py writes the real columns (they belong to the play, not to the map) ----
GROUPS['Timing carry-over'] = lambda: {'timing carry-over: error of the note before / 300 window': burst(0.415)[0] / 100.0, 'timing carry-over: mean error 2 to 4 notes back': burst(0.415)[1], 'timing carry-over: mean error 5 to 16 notes back': fr(load(['p_aim_d']).p_aim_d.values)}; KEYS['carry'] = 'Timing carry-over'

def g_aclong13():
    """fit v8's longer aim-control memory (keep 0.95) by the s23 rule: the run includes the change into the note, and a steady move (change under 0.15) keeps at most 0.4 of it"""
    import numpy as np
    t = T(['p_ac_chgraw', 'p_aim_d']); d = t.v('p_aim_d'); x = np.minimum(2.0, t.v('p_ac_chgraw')); f = np.minimum(0.95, 0.5 ** (t.dtp / 0.5)); f[t.first] = 0.0; f = np.where(x < 0.15, np.minimum(f, 0.4), f); fl = f.tolist(); xl = (x * 0.05).tolist(); out = [0.0] * t.n; R_ = 0.0
    for k in range(t.n): R_ = fl[k] * R_ + xl[k]; out[k] = R_
    a_ = np.array(out) * np.where(t.first, 0.0, 1.0 / (1.0 + (d / 2.0) ** 4.0))
    return {'aim control, memory keep 0.95 (now 0.75)': fr(L1(a_ * (1 - t.share))), 'the same, on stream-like notes': fr(L1(a_ * t.share))}
GROUPS['Aim control: a longer memory beside the current one'] = g_aclong13

# ---- the front (written 2026-11-29 for the oO!ps core) ----
SCORE_COLS = ['split_w', 'split_share', 'aim_effort_full', 'aim_effort', 'aim_short', 'aim_run', 'aim_run_full', 'aim_exit_gate', 'aim_exit', 'ac_speed_chg', 'ac_run', 'ac_score', 'sp_score', 'st_score', 'st_chain', 'st_member', 'st_length', 'ss_spacing', 'ss_score', 'ss_exit', 'ss_chain', 'ss_effort', 'ss_short', 'ss_run', 'fc_score', 'sl_score', 'sl_checkpoints', 'rd_surprise', 'rd_clutter_appear', 'rd_lead_s', 'rd_distractor', 'rd_order', 'rd_score', 'rd_exit', 'hd_queue']
FEATURE_COLS = {'gap_prev_ms': np.float32, 'gap_next_ms': np.float32, 'on_screen': None, 'vis_ms': np.float32, 'gone_before_move': None, 't_real_ms': None, 'obj_type': None, 'angle_prev': np.float32, 'm_hd': None, 'od_eff': np.float32, 'radius_px': np.float32, 'cs_eff': np.float32}
V14_FIELDS = ('fast', 'flow', 'sl_lazy_r', 'sl_lazy_rps', 'sl_lazy_n', 'sl_tail_r', 'sl_hold', 'sl_arrive', 'sl_after_ms')   # only a release with the fit v14 blocks gives these
def piece_frame(map_result, skills_result):
    """one map's circles and sliders in note order, as the table the builders read: the skill scores and their pieces (32-bit, as the fit's piece table held them) beside the measured fields they need"""
    feats = {r['note_idx']: r for r in map_result['notes'] if r['obj_type'] < 2}; sk = sorted(skills_result['notes'], key=lambda r: r['note_idx']); cols = {}
    for c in SCORE_COLS + [f for f in skills_result['fields'] if f.startswith('p_') or f in V14_FIELDS]: cols[c] = np.array([np.nan if r.get(c) is None else r[c] for r in sk], dtype=np.float32)
    for c, typ in FEATURE_COLS.items():
        v = [feats[r['note_idx']].get(c) for r in sk]; cols[c] = np.array([np.nan if x is None else x for x in v], dtype=typ or (np.float64 if any(x is None for x in v) else np.int64))
    cols['note_idx'] = np.array([r['note_idx'] for r in sk], np.int64); cols['ver'] = np.zeros(len(sk), np.int64); cols['beatmap_id'] = np.zeros(len(sk), np.int64); return pd.DataFrame(cols)
def standard_inputs(frame, rel):
    """the rulers' newer inputs for one map, standardized with the fit's own means and spreads. Returns (miss inputs n x 37, timing inputs n x 12, extra: finger control rebuilt for each ruler, the knee's rate and burst length, tapped or not)"""
    global FRAME; FRAME = frame; _BURST.clear(); M = len(frame); init(np.arange(M)); G = load(list(SK.values()) + ['obj_type']); head = (G.obj_type.values == 1).astype(np.float64); INNER = rel['inner']
    def head_group(): return dict({'slider head': head}, **{'slider head x ' + k: head * (L1(G[c].values) - INNER[k][0]) / INNER[k][1] for k, c in SK.items()})
    def build(groups, stats):
        d = {}
        for g_ in groups:
            cols = head_group() if g_ == 'head' else GROUPS[KEYS[g_]]()
            for nm, c in cols.items():
                if not nm.startswith('the finished score'): d[nm] = c
        if list(d) != list(stats): raise ValueError('the release lists other inputs than the core builds')
        Bm = np.zeros((M, len(d)), np.float32)
        for j, (nm, c) in enumerate(d.items()):
            Bm[:, j] = (np.nan_to_num(np.asarray(c, float)) - stats[nm]['mean']) / stats[nm]['sd']
            if nm == 'share of the map played': Bm[:, j] = 0.0
        return Bm
    NEWM = build(['reading', 'aclong', 'chain', 'head', 'rest', 'share', 'mapskills'], rel['miss_new_inputs']); NEWT = build(['rest', 'readingnolead'], rel['timing_new_inputs']); FCJ = rel['finger_control']
    Cc = ['fc_score', 'p_fcm_sync', 'p_fcm_mix', 'p_fcm_trip', 'p_fcm_chg', 'p_fcm_steady']; Pn = np.column_stack([np.log1p(np.clip(np.nan_to_num(frame.fc_score.values.astype(float)), 0, None))] + [np.nan_to_num(frame[c].values.astype(float)) for c in Cc[1:]]); FCR = Pn @ np.array([FCJ['recipe'][n] for n in FCJ['names']])
    rate, ln = burst(0.415); tap = ((np.nan_to_num(frame.p_aim_d.values.astype(float)) < 2) & (rate >= 60)); FRAME = None
    return NEWM, NEWT, dict(fc_miss=((FCR - FCJ['miss']['mean']) / FCJ['miss']['sd']).astype(np.float32), fc_timing=((FCR - FCJ['timing']['mean']) / FCJ['timing']['sd']).astype(np.float32), r10=(np.clip(rate, 30, 450) / 10).astype(np.float32), ln=ln.astype(np.float32), tap=tap, dist=np.nan_to_num(frame.p_aim_d.values.astype(float)).astype(np.float32))   # dist (fit v15): the distance from the note before in circle diameters, for the inputs fit v15 added

# ---- one call at a time inside a process -------------------------------------------------------------------------------------------------------------------------------
# The copied functions above pass a few values to each other through this module's own variables (set anew on every call). The lock makes a call finish before the next one
# starts, so the calls are safe from several threads; separate processes never share anything.
import threading as _threading, functools as _functools
_LOCK = _threading.RLock()
def _one_at_a_time(fn):
    @_functools.wraps(fn)
    def locked(*a, **k):
        with _LOCK: return fn(*a, **k)
    return locked
standard_inputs = _one_at_a_time(standard_inputs)
