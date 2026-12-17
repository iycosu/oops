"""core/play.py - oO!ps scoring core, part 3: one play's values on the boards.

    kind_shares(...)  -> for every missed note, the shares of the five miss kinds it is sorted into (measured, not typed: v7shares.py's dist2 rule)
    play_values(judged, skills_result, read, sliders, table, rulers_release, boards_release, play_form=False) -> per board: marks lost, claims, misses, value, counts or not

judged = judge.judge_play(...), the rest is the map side (skills.skill_scores, rulers.read_map, rulers.read_sliders, expect.expected_marks). Needs numpy. The rules are
b13_values.py's (marks lost, claims, miss counts), the adopted Speed claim curve and the evidence fraction per board. The 1% per miss rule is not in a play's value (core 1.0.16); it is worked out beside it for the leaderboard list."""
import numpy as np
import game_rules
import expect as E
PLAY_FORMAT_VERSION = 1
KIND_ORDER = ['aim', 'ssaim', 'tap', 'stream', 'read']
def play_arrays(judged, read):
    """the play's notes as arrays in the map side's note order: missed, hit quality (300 = 1, 100 = 1/3, 50 = 1/6, miss = 0), reached"""
    by = {x['note_idx']: x for x in judged['notes']}; rows = [by[i] for i in read['note_idx']]; J = np.array([np.nan if x['judgement'] is None else x['judgement'] for x in rows], float); reached = np.array([bool(x['reached']) for x in rows]); y = reached & (J == 0)
    q = np.where(y, 0.0, np.where(J >= 300, 1.0, np.where(J >= 100, 1 / 3, 1 / 6))); return rows, y, q, reached
def kind_shares(rows, y, read, skills_result):
    sk = {r['note_idx']: r for r in skills_result['notes']}; idx = read['note_idx']; f = lambda k, nan=np.nan: np.array([nan if x.get(k) is None else x[k] for x in rows], float); od = read['od'].astype(float); w50 = game_rules.windows_at(od, np.asarray(read['rate'], float))[2]
    err = np.abs(f('press_err_ms')); has = np.isfinite(err); dist = f('press_dist'); cur = np.nan_to_num(f('cur_at'), nan=9.0); cmin = np.nan_to_num(f('cur_min'), nan=9.0); wn = np.nan_to_num(f('wrong_note')) > 0; stm = np.array([sk[i]['st_member'] for i in idx], float); s = np.clip(np.array([sk[i]['split_share'] for i in idx], float), 0, 1)
    with np.errstate(invalid='ignore'):
        rd_ = (wn & ~(stm > 0.5)) | (has & (dist <= 1) & (err <= w50)) | (~has & (cmin > 2)); aim = (has & (dist > 1) & ~((err > w50) & (cur <= 1))).astype(float)
    k = y & ~rd_; return np.stack([np.where(k, aim * (1 - s), 0.0), np.where(k, aim * s, 0.0), np.where(k, (1 - aim) * (1 - s), 0.0), np.where(k, (1 - aim) * s, 0.0), (y & rd_).astype(float)], 1)
def play_values(judged, skills_result, read, sliders, table, rel, B, kind=None):
    if B.get('claims') == 'fitted' and read.get('claim_miss_fit') is not None: read = dict(read, claim_miss=read['claim_miss_fit'], claim_timing=read['claim_timing_fit'])   # fit v16, the boards' switch (as in expect.expected_marks)
    rows, y, q, reached = play_arrays(judged, read); n = len(y); KINDS = rel['kinds']; SK = B['skill_boards']; KSET = B['kinds_of_board']; EF = B['evidence_fraction']; floor = B['claim_floor']; MK = B['slider_marks']; out = {}
    if kind is None: kind = kind_shares(rows, y, read, skills_result)
    shares = kind   # the five kinds of a miss as they looked in the replay: kept in the play's record as a diagnosis
    if list(KINDS) == ['any']: kind = np.asarray(kind, float).sum(1, keepdims=True)   # the reduced fit v15: one ruler for all misses, so a miss counts for a board by the board's claim on the note, whatever the miss looked like
    CM = read['claim_miss'].astype(float); CT = read['claim_timing'].astype(float); first = np.zeros(n, bool); first[0] = True; fac, b3 = E.speed_factor(read['r10'], first, B['speed_claim'])
    by = {x['note_idx']: x for x in judged['notes']}; srow = [by[i] for i in sliders['note_idx']]; tail = np.array([float(x['tail_dropped'] or 0) for x in srow]); tmiss = np.array([float(x['ticks_missed'] or 0) for x in srow]); ticks = np.asarray(sliders['ticks'], float)
    sl_lost = float((MK['tail'] * tail + MK['tick'] * tmiss).sum()); sl_marks = float((MK['tail'] + MK['tick'] * ticks).sum())
    def finish(b, lost, claimed, misses, min_claims):
        v = E.value_from_table(table['boards'][b], lost, EF[b], B); v = v if B.get('value_floor_points') is None else max(float(B['value_floor_points']), v); rule = v * 0.99 ** max(misses - B['one_percent_per_miss_past'], 0); out[b] = dict(marks_lost=lost, claimed=claimed, misses=misses, value_before_rule=v, value=v, value_with_miss_rule=rule, counts=bool(claimed >= min_claims))   # iyc 2026-12-04: the 1% per miss rule is out of a play's value; it is applied only where the leaderboard list is made (value_with_miss_rule is what the play enters that list with). value_before_rule stays, equal to value, for records and readers from before core 1.0.16   # a value is never below the floor (iyc 2026-11-29: 0, as for map levels)
    for name, others in (B.get('claims_added') or {}).items():   # as in expect.expected_marks
        j = SK.index(name); CM = CM.copy(); CT = CT.copy(); CM[:, j] = CM[:, j] + sum(read['claim_miss'].astype(float)[:, SK.index(o)] for o in others); CT[:, j] = CT[:, j] + sum(read['claim_timing'].astype(float)[:, SK.index(o)] for o in others)
    MKH = float(MK.get('head') or 0.0); hd = np.isin(np.asarray(read['note_idx']), np.asarray(sliders['note_idx'])) if len(srow) else np.zeros(n, bool); hlost = float(np.where(y, 1.0, 1 - q)[hd].sum()); afw = np.asarray(read['after_slider_miss'], float) * (~hd) if (B.get('slider_after') and read.get('after_slider_miss') is not None) else np.zeros(n); alost = float((np.where(y, 1.0, 1 - q) * afw).sum())
    # miss_timing_floor (fit v15, iyc 2026-12-07 08:35 "set the cost as the cost of a 50"): the share of a miss that is not of the board's kinds still loses that share of the note's timing claim x the floor (5/6, what a 50 loses), so a hit turned into a miss never loses less than the hit did. Absent (fit v14 and before): that share loses nothing. expect.expected_marks counts the same way.
    for j, name in enumerate(SK):
        ks = [KINDS.index(k) for k in KSET[name]]; mk = kind[:, ks].sum(1); wm = CM[:, j] * (fac if name == 'Speed' else 1.0); wt = CT[:, j] * (fac if name == 'Speed' else 1.0); use = (wm > floor) | (wt > floor); u = np.where(y, mk, 1.0) * use
        if int((u > 0).sum()) < 3: continue
        on = u > 0; mfl = float(B.get('miss_timing_floor') or 0.0); other = mfl * float(((use - u) * wt)[y].sum()) if mfl else 0.0; finish(name, other + float((u * np.where(y, wm + wt, wt * (1 - q)))[on].sum()), float(wm[on].sum()), float((u * y * ((wm + wt) > 0))[on].sum()), B['min_claims']['default'])
        if name == 'Speed': out[name]['bpm_of_claims'] = float((wm[on] * b3[on]).sum() / max(wm[on].sum(), 1e-9))
    if n >= 3: finish('General', float(np.where(y, 1.0, 1 - q).sum()) + sl_lost, float(n), float(y.sum()), B['min_claims']['default']); out['General']['slider_marks'] = sl_marks
    if len(srow) >= 20: finish('Slider tech', sl_lost + MKH * hlost + alost, sl_marks + MKH * float(hd.sum()) + float(afw.sum()), float(tail.sum() + tmiss.sum() + (y[hd].sum() if MKH else 0.0) + float((y * afw).sum())), B['min_claims']['slider_tech'])
    return dict(format_version=PLAY_FORMAT_VERSION, boards=out, kind=shares, complete=bool(reached.all()))
