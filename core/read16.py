"""read16.py - core draft for fit v16 (core 1.0.23 in the making; not part of the live core): fit v16's table reading handed to the core's own scoring.
The core's expected marks and play values (expect.py, play.py) take a release's rulers, its boards and a map reading in the shape rulers.read_map gives. This module
gives them those three for fit v16, so the scoring arithmetic stays the core's own:
    rel16(base, T16)        the release's rulers with fit v16's put in (the miss ruler, the carry-over inputs' averages, the limits, the carry by tap rate)
    boards16(B, T16)        the release's boards with where fit v16's limits start, and the hit window's bound switched on; anchors and lines are NOT sized here
    read_map16(...)         one map's reading: the miss reading and the timing reading from the table (table_read.py), everything else as rulers.read_map gives it
    read_sliders16(...)     the map's sliders on fit v16's two slider marks rulers
The claims are today's (rulers.read_map's) until the claim switch is built. Nothing here is calibrated: a board made with it needs its anchors and lines sized again."""
import numpy as np
import table_read as TR
def rel16(base, T16):
    rel = TR.fit_rel(base, T16); M = T16['miss']; nbase = len(base['miss'][base['kinds'][0]]['w']); cs = T16['measured_from']['miss']['stats']['carry']
    if [n_ for n_ in M['names'][nbase - 11:nbase] if not (n_.startswith('miss carry-over') or n_.startswith('timing before'))]: raise ValueError('the last 11 of the miss ruler\'s first %d inputs are not the carry-over inputs' % nbase)
    rel['kinds'] = list(base['kinds']); rel['miss'] = {kk: dict(w=[float(x) for x in M['w'][:nbase]], stl=M['stl'], acl=M['acl'], sizes=dict(M['sizes'])) for kk in rel['kinds']}; rel['miss_carry_over'] = [dict(mean=float(v[0]), sd=float(v[1])) for v in cs.values()]
    L = T16['limits']; rel['limits'] = dict(soft=float(L['soft']), reference={n_: float(v['line'][0]) for n_, v in L['limits'].items()}); rel.pop('state_occupancy', None); rel.pop('miss_extra', None); rel.pop('miss_extra_not_adopted', None); rel['model'] = T16['model']
    if T16.get('timing_carry'): rel['timing_carry'] = T16['timing_carry']
    else: rel.pop('timing_carry', None)
    return rel
def boards16(B, T16):
    B = dict(B); B['limit_positions'] = {n_: dict(mean=float(v['line'][0]), slope=float(v['line'][1]), low=6.0, high=45.0) for n_, v in T16['limits']['limits'].items()}; B['window_bound'] = bool(T16['timing'].get('window_bound')); B['state_reading'] = None; B['model'] = T16['model']; return B
def read_map16(map_result, skills_result, base, T16, bodies, tempo, IN, RU):
    old = RU.read_map(map_result, skills_result, base, tempo=tempo); MT = TR.miss_table(map_result, skills_result, base, T16, bodies, tempo, IN, RU); TT = TR.timing_table(MT, base, T16)
    if list(old['note_idx']) != list(MT['note_idx']): raise ValueError('the table reading does not have the notes of the core\'s reading')
    out = dict(old); n = len(MT['note_idx']); snc = TT['snc'].astype(np.float64); TC = T16.get('timing_carry')
    if TC:   # the carry by tap rate, as rulers.read_map applies it
        ed = TC['edges']; nbn = len(ed) - 1; ln = TT['ln'].astype(float); cell = np.where(ln < 0.807, 0, np.where(TT['dist'].astype(float) < 2, 1, 2)) * nbn + np.clip(np.searchsorted(ed, TT['r10'].astype(float), side='right') - 1, 0, nbn - 1); rho = np.clip(np.array(TC['table'], float)[cell], 0.0, 0.95)
        feats = {r['note_idx']: r for r in map_result['notes'] if r['obj_type'] < 2}; gp = np.array([np.nan if feats[i].get('gap_prev_ms') is None else feats[i]['gap_prev_ms'] for i in MT['note_idx']], float); prevn = np.isfinite(gp) & (gp > 0) & (gp <= 2000); snc = snc + np.where(prevn, 0.5 * np.log((1 - float(TC['one']) ** 2) / (1 - rho ** 2)), 0.0)
    out['eta'] = {kk: MT['eta'].astype(np.float32) for kk in base['kinds']}; out['snc'] = snc.astype(np.float32); out['limits'] = {k_: (TT['limit_weights'][k_] * TT['limit_kinds'][k_]).astype(np.float32) for k_ in TT['limit_kinds']}
    CL = T16.get('claims_fitted')
    if CL:   # the fit-built claims beside today's (claims16.py); which of the two the boards use is the boards' switch, the reading holds both
        import claims16; FC = claims16.fitted_claims(MT, TT, T16, CL, list(base['boards']['skills']), float(base['boards']['timing_nobodys_share']), float(T16['limits']['soft']), {k_: float(v['line'][0]) for k_, v in T16['limits']['limits'].items()}); out['claim_miss_fit'] = FC['claim_miss']; out['claim_timing_fit'] = FC['claim_timing']; out['after_slider_miss'] = FC['after_miss']; out['after_slider_timing'] = FC['after_timing']
    C_ = MT['ctx']; out['own'] = dict(acl=np.nan_to_num(C_['acl']).astype(np.float32), vis_ms=np.nan_to_num(C_['vis'], nan=600.0).astype(np.float32), rho=(rho if TC else np.full(n, 0.0)).astype(np.float32), **{k_: np.nan_to_num(np.asarray(v, float)).astype(np.float32) for k_, v in C_['TERM'].items()})   # what a player's own numbers are sized on (the prediction call, iyc 2026-12-15 18:17): the two own-cost inputs beside st_length, the five terms, the visible time, the carry by tap rate
    out['cf'] = np.zeros(n, np.float32); out['cd'] = np.zeros(n, np.float32); out.pop('state_clean', None); out.pop('state_recent', None); out.pop('_BT', None); out['table'] = dict(miss=MT, timing=TT); return out
def read_sliders16(map_result, skills_result, read, T16, IN, RU, client_stable=False):
    S = TR.slider_table(map_result, skills_result, read['table']['miss'], T16, IN, RU, client_stable=client_stable); return dict(format_version=RU.RULERS_FORMAT_VERSION, note_idx=S['note_idx'], tail_eta=S['tail_eta'], tick_eta=S['tick_eta'], ticks=S['ticks'])
