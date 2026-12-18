"""core/oops.py - the oO!ps scoring core's three calls. Plain data in, plain data out (everything returned can be written as JSON; per-note data comes as one list per field); no files but the release folder, no
state between calls, no player.

    release = load_release(folder)
    score_map(osu_bytes, mods, mod_settings, release, notes='scoring' | 'all')      -> the map entry (cache it under entry['key'])
    score_play(osr_bytes, osu_bytes, release, map_entry=None, notes=True)             -> the play: header, reasons, board values, per-note record
    levels(plays, tables, release, facts=None, as_of=None, timing_tables=None, also_statuses=None)        -> per board the level after every counted play, and where it stands; with timing_tables, each play's unstable rate against expected
    trend(points, release, reference_time=None, lower_is_better=True)                 -> trend figures for a series over time: change per month, then, latest, best
    estimate(map_entry, player_levels, release)                                        -> for a map not played yet (any mods): what a player of those levels can expect
    export_wanted(header, facts, release)                                             -> can the fit use this play, should its map file travel with it, and why not

Every output carries the model (release['model']), the code's version (core_version) and a format version. Cache under (model, core_version, key): a change of either
makes stored entries stale, and score_play refuses an entry of another model or code version.
No call raises on a bad file: a map or play that cannot be scored comes back with scored / judged False and a reason. Reason codes: see FIELDS.md."""
import bisect
import json, os, re, hashlib
import numpy as np
import judge, mapnotes, skills, rulers, expect, play as playmod, stats as statsmod, table_inputs, predict as predictmod, game_rules
FORMAT_VERSION = 1
OWN_FIELDS = ('acl', 'vis_ms', 'rho', 'hd_on', 'stamina', 'lowar', 'ov_far', 'ov_adj')   # the per-note inputs of the prediction call's own numbers
CORE_VERSION = '1.0.25'   # the code's own version: raise it with every change that can change an output
SCORING_FIELDS = ['note_idx', 'obj_type', 't_real_ms', 'od_eff', 'st_member', 'split_share', 'gap_prev_ms', 'jump_r', 'angle_prev', 'speed_ratio', 'on_screen', 'overlap_prev', 'stack_depth']   # the last seven are for the skill stats (1.0.7)   # what score_play reads from a map entry's notes, beside the readings and claims
def load_release(folder):
    R = json.load(open(os.path.join(folder, 'rulers.json'), encoding='utf-8')); B = json.load(open(os.path.join(folder, 'boards.json'), encoding='utf-8')); S = json.load(open(os.path.join(folder, 'skills.json'), encoding='utf-8'))
    P = json.load(open(os.path.join(folder, 'mods.json'), encoding='utf-8'))
    if not (P['read_by_model'] == judge.MODELLED_MODS == mapnotes.MAP_MOD_ORDER == judge.MAP_MOD_ORDER): raise ValueError('the release lists other mods as read by the model than this code reads')
    return dict(model=R['model'], core_version=CORE_VERSION, rulers=R, boards=B, skills=skills.load_skill_params(S), mods=P)
def _stamp(release, **more): return dict(format_version=FORMAT_VERSION, model=release['model'], core_version=CORE_VERSION, **more)
def _alike_numbers(B, ml, claimed, counts, n, tap_bpm):
    """round 13, the small fixed set of numbers per map the app keeps with the map's rating, to work out how alike two maps are by the release's rule (boards.json map_alike)"""
    R = B['map_alike']; sp = _bid(B, 'Speed')
    return dict(levels={b: (None if ml.get(b) is None else round(float(ml[b]), 1)) for b in R['level_boards']}, shares={b: round(float(claimed.get(b, 0.0)) / max(n, 1), 4) for b in R['share_boards']},
                speed_tap_bpm=(None if tap_bpm is None else round(tap_bpm, 1)), speed_counts=bool(counts.get(sp, False)), notes=int(n))
def alike_distance(a, b, release):
    """round 13: how far apart two maps are, from their 'alike' numbers (score_map) and the release's rule. Smaller = more alike. The app applies the same rule itself (iyc 2026-12-09 20:22); this is the core's own working of it, to test against.
    The square root of: for every level board ((a - b) / level_spread)^2, or missing_one when one map has no level there, or 0 when neither has; plus share_weight x ((a - b) / that board's share spread)^2 for every share board;
    plus the Speed tap rate part: ((a - b) / tap_spread)^2 when Speed counts on both maps, tap_one_only when on one, 0 when on neither; plus notes_weight x ((ln a - ln b) / notes_log_spread)^2."""
    import math
    R = release['boards']['map_alike']; d = 0.0
    for q in R['level_boards']:
        x, y = a['levels'].get(q), b['levels'].get(q)
        d += 0.0 if (x is None and y is None) else (R['level_missing_one'] if (x is None or y is None) else ((x - y) / R['level_spread']) ** 2)
    for q in R['share_boards']: d += R['share_weight'] * ((a['shares'][q] - b['shares'][q]) / R['share_spread'][q]) ** 2
    if a['speed_counts'] and b['speed_counts'] and a['speed_tap_bpm'] is not None and b['speed_tap_bpm'] is not None: d += ((a['speed_tap_bpm'] - b['speed_tap_bpm']) / R['tap_spread']) ** 2
    elif a['speed_counts'] or b['speed_counts']: d += R['tap_one_only']
    d += R['notes_weight'] * ((math.log(max(a['notes'], 1)) - math.log(max(b['notes'], 1))) / R['notes_log_spread']) ** 2
    return math.sqrt(d)
def _bid(B, name): return next(b['id'] for b in B['boards'] if b['name'] == name)
def _f(x):
    if x is None: return None
    if hasattr(x, 'item'): x = x.item()
    if isinstance(x, float): return None if x != x else float('%.7g' % x)   # seven significant digits: far below anything a value can show, and it keeps stored entries small
    return x
def _columns(rows):
    """a list of records as one list per field (how the calls return per-note data: smaller to store, same content); _records() turns it back"""
    fields = list(dict.fromkeys(k for r in rows for k in r)); return {k: [_f(r.get(k)) for r in rows] for k in fields}
def _records(cols):
    keys = list(cols); n = len(cols[keys[0]]) if keys else 0; return [{k: cols[k][i] for k in keys} for i in range(n)]
def map_key(osu_bytes, mods='NM', mod_settings=''):
    """The cache key of a map under mods, without scoring anything (a few thousandths of a second): [sha256 of the .osu bytes, key mods, key settings].
    mods as for score_map: text, or lazer's own list. Raises ValueError('bad_mods ...') for mods in another form."""
    return list(mapnotes.map_key(osu_bytes, mods, mod_settings))
def replay_key(osr_bytes, osu_bytes):
    """The same key for the map a replay was played on, read from the replay's own mods, without judging the play. None when the replay cannot be read."""
    try: r = judge.read_osr(osr_bytes); md = judge._mods(r['extra'], r['mods'])
    except Exception: return None
    mods = ''.join(md) or 'NM'; ms = ' '.join(a + '(' + ','.join('%s=%s' % kv for kv in st.items()) + ')' for a, st in md.items() if st)
    try: return [hashlib.sha256(osu_bytes).hexdigest(), judge.canon_mods(mods), judge.canon_settings(mods, ms)]
    except ValueError: return None
NOT_MODELLED = dict(slider_length_px=100000.0, slider_events=5000, coordinate=10000.0)   # the line between a map the model reads and one it does not (core 1.0.15). The fit's own maps reach 8,617 px of slider travel, 238 ticks and repeats on one slider, and coordinates of 512
def not_modelled(osu_bytes):
    """A map built to break things is not valued (asked by the app session, round 9, 2026-12-02: a tester's map with two sliders 85,974,304 px long): None, or the reason in words.
    Not modelled: a slider longer than 100,000 px (the length past which lazer itself stops placing ticks), a slider with more than 5,000 ticks and repeats, or a note or slider
    control point more than 10,000 px from the origin, or a number in a note that is not finite. score_map then answers scored False with the reason 'not_modelled', and
    score_play gives such a play no board values (the play is still judged)."""
    try: mp = judge.read_osu(osu_bytes.decode('utf-8-sig', errors='replace').replace('\r\n', '\n').replace('\r', '\n'))
    except Exception: return None   # a file that cannot be read is 'unreadable', decided by the scoring itself
    N = NOT_MODELLED; fin = lambda *v: all(isinstance(x, (int, float)) and x == x and abs(x) != float('inf') for x in v)
    for o in mp.get('objs', []):
        pts = [(o.get('x', 0), o.get('y', 0))] + [tuple(p)[:2] for p in (o.get('cpts') or [])]
        if not all(fin(*p) for p in pts) or not fin(o.get('t', 0)): return 'a note with a number that is not finite (at %s ms)' % o.get('t')
        if max(max(abs(a_), abs(b_)) for a_, b_ in pts) > N['coordinate']: return 'a note or slider point more than %d px away (at %d ms)' % (N['coordinate'], o['t'])
        if o.get('kind') == 'slider':
            if not fin(o.get('length', 0), o.get('vel', 0)) or o.get('length', 0) > N['slider_length_px']: return 'a slider of %s px (at %d ms); the model reads sliders up to %d px' % ('{:,.0f}'.format(o.get('length', 0)) if fin(o.get('length', 0)) else 'no finite length', o['t'], N['slider_length_px'])
            if max(1, o.get('slides', 1)) > N['slider_events'] or len(judge.slider_events(o, mp['TR'], mp.get('ver', 14))[1]) > N['slider_events']: return 'a slider with more than %d ticks and repeats (at %d ms)' % (N['slider_events'], o['t'])
    return None
def _ar_own(rd):
    """per map and mods, what approach rate itself adds to each reading (one figure per kind of miss; for timing one for circles and one for slider heads): the skill pages' own comfort curve takes it out of what it expects (core 1.0.19)"""
    ao = rd.get('ar_own') or {}; hd = np.asarray(rd['head'], bool); out = {k: _f(float(np.mean(v))) for k, v in ao.items() if k != 'timing'}
    if 'timing' in ao: t = np.asarray(ao['timing'], float); out['timing'] = _f(float(t[~hd].mean()) if (~hd).any() else float(t.mean())); out['timing_head'] = _f(float(t[hd].mean()) if hd.any() else out['timing'])
    return out
def score_map(osu_bytes, mods='NM', mod_settings='', release=None, notes='scoring'):
    """One beatmap under one mod combination. The slow call; its result depends on the map file, the mods and the release only, so it is computed once and kept.
    mods: text ('HDDT', with mod_settings 'DT(speed_change=1.3)') or lazer's own list form (see mapnotes.mods_text).
    notes='scoring': per note only what score_play needs (small). notes='all': every measured field, every skill score and piece as well (for an inspector).
    A map that cannot be scored comes back with scored False and reasons: 'bad_mods', 'mode' (not an osu!standard map), 'no_notes', 'unreadable' (with 'error')."""
    try: key = list(mapnotes.map_key(osu_bytes, mods, mod_settings))
    except ValueError as e: return _stamp(release, key=None, scored=False, reasons=['bad_mods'], error=str(e))
    m = re.search(rb'^[ \t]*Mode[ \t]*:[ \t]*(\d+)', osu_bytes[:20000], re.M)
    if m and int(m.group(1)) != 0: return _stamp(release, key=key, scored=False, reasons=['mode'], error='the beatmap file is for another game mode (%d)' % int(m.group(1)))
    try:
        why = not_modelled(osu_bytes)
        if why: return _stamp(release, key=key, scored=False, reasons=['not_modelled'], error=why)
        return _score_map(osu_bytes, key, release, notes)
    except Exception as e: return _stamp(release, key=key, scored=False, reasons=['unreadable'], error=repr(e)[:200])
def _score_map(osu_bytes, key, release, notes):
    REL, B = release['rulers'], release['boards']; A = mapnotes.map_notes(osu_bytes, key[1], key[2]); Q = skills.skill_scores(A, release['skills'])
    if not Q['notes']: return _stamp(release, key=key, map=A['map'], scored=False, reasons=['no_notes'])
    btt, bbl = statsmod.beat_lengths(osu_bytes.decode('utf-8-sig', errors='replace').replace('\r\n', '\n').replace('\r', '\n')); rd = rulers.read_map(A, Q, REL, tempo=(btt, bbl), bodies=(table_inputs.slider_bodies(mapnotes, osu_bytes, key[1], key[2], float(A['map']['radius_px'])) if REL.get('table16') else None)); sl = rulers.read_sliders(A, Q, REL); feats = {r['note_idx']: r for r in A['notes']}; sk = {r['note_idx']: r for r in Q['notes']}; T = expect.expected_marks(rd, sl, REL, B, [feats[i]['t_real_ms'] for i in rd['note_idx']]); lv = expect.map_levels(T, B)
    slp = {i: j for j, i in enumerate(sl['note_idx'])}; SKB = B['skill_boards']; out = []; rate_ = float((A.get('map') or {}).get('rate') or 1.0)
    for j, i in enumerate(rd['note_idx']):
        r = dict(feats[i]) if notes == 'all' else {k: feats[i].get(k) for k in SCORING_FIELDS if k in feats[i]}
        r['rate'] = rate_   # core 1.0.23: the 100 and 50 windows are the map's own over the rate of play (game_rules.windows_at), so every note carries the rate
        r.update({k: sk[i].get(k) for k in (sk[i] if notes == 'all' else ('st_member', 'split_share', 'split_w', 'rd_clutter_appear'))}); r['note_idx'] = i
        for k in REL['kinds']: r['hard_' + k] = _f(float(rd['eta'][k][j]) + B['anchors'][k])   # the level at which this kind of miss is a coin flip on the note, read clean
        r.update(timing_reading=_f(float(rd['snc'][j]) + B['anchors']['timing']), knee_u=_f(rd['u'][j]), knee_r10=_f(rd['r10'][j]), knee_tapped=bool(rd['tap'][j]), knee_cf=_f(rd['cf'][j]), knee_cd=_f(rd['cd'][j]), speed_bpm_held=_f(T['speed_bpm_held'][j]), speed_claim_factor=_f(T['speed_factor'][j]))
        for nm_, lc_ in (rd.get('limits') or {}).items(): r[rulers.LIMIT_KEYS[nm_]] = _f(lc_[j])   # fit v15: how much the note's timing widens per step of tap rate past each limit (0 where the limit does not apply)
        for q, b in enumerate(SKB): r['claim_miss_' + _bid(B, b)] = _f(rd['claim_miss'][j, q]); r['claim_timing_' + _bid(B, b)] = _f(rd['claim_timing'][j, q])
        if rd.get('own') is not None:   # core 1.0.23: what the prediction call sizes a player's own numbers on (predict.py)
            r.update(run_ln=_f(rd['ln'][j]), run_dist=_f(rd['dist'][j]), chain_length=_f(rd['st_length'][j]), slider_head=bool(rd['head'][j]), reading_od=_f(rd['od'][j])); r.update({'own_' + k_: _f(np.asarray(rd['own'][k_], float)[j]) for k_ in OWN_FIELDS})
        gp = feats[i].get('gap_prev_ms'); r['gap_beats'] = _f((gp * rate_) / bbl[max(0, bisect.bisect_right(btt, feats[i]['t_real_ms'] * rate_) - 1)]) if (gp and bbl) else None   # the gap before the note in beats of the map's tempo (0.25 = a quarter note); for the skill stats' runs
        if i in slp: r.update(tail_reading=_f(sl['tail_eta'][slp[i]]), tick_reading=_f(sl['tick_eta'][slp[i]]), ticks_and_repeats=_f(sl['ticks'][slp[i]]))
        out.append(r)
    # would a full play of this map count on each board? (the same rule as for a play: 20 claimed notes; Slider tech 10 slider marks on 20 sliders)
    tap_bpm = None
    fac, _b3 = expect.speed_factor(rd['r10'], np.arange(len(rd['note_idx'])) == 0, B['speed_claim']); cfl = B['claim_floor']; MKS = B['slider_marks']; claimed = {}; counts = {}
    ADD = B.get('claims_added') or {}
    for q, b in enumerate(SKB):
        wm = (np.asarray(rd['claim_miss'][:, q], float) + sum(np.asarray(rd['claim_miss'][:, SKB.index(o)], float) for o in ADD.get(b, []))) * (fac if b == 'Speed' else 1.0); wt = (np.asarray(rd['claim_timing'][:, q], float) + sum(np.asarray(rd['claim_timing'][:, SKB.index(o)], float) for o in ADD.get(b, []))) * (fac if b == 'Speed' else 1.0); on = (wm > cfl) | (wt > cfl)
        if b in T['boards']: claimed[_bid(B, b)] = float(wm[on].sum()); counts[_bid(B, b)] = bool(int(on.sum()) >= 3 and wm[on].sum() >= B['min_claims']['default'])
        if b == 'Speed': tap_bpm = float((wm[on] * _b3[on]).sum() / wm[on].sum()) if float(wm[on].sum()) > 0 else None   # the tap rate of the notes Speed claims, in BPM as 1/4 notes (round 13)
    if 'General' in T['boards']: claimed[_bid(B, 'General')] = float(len(rd['note_idx'])); counts[_bid(B, 'General')] = bool(len(rd['note_idx']) >= B['min_claims']['default'])
    if 'Slider tech' in T['boards']: sm = float((MKS['tail'] + MKS['tick'] * np.asarray(sl['ticks'], float)).sum()) + float(MKS.get('head') or 0.0) * len(sl['note_idx']); claimed[_bid(B, 'Slider tech')] = sm; counts[_bid(B, 'Slider tech')] = bool(len(sl['note_idx']) >= 20 and sm >= B['min_claims']['slider_tech'])
    floor = B.get('map_level_floor_points'); top = (B.get('operating_range_top') or {}).get('points', {}); ml = {_bid(B, b): (float(v) if floor is None else max(float(floor), float(v))) for b, v in lv.items()}
    low = {_bid(B, b): bool(float(v) > top[b]) for b, v in lv.items() if b in top}   # above anything a player of the fit has played: the model's expectation, with no play behind it
    eur = expect.expected_ur_table(out, REL, B, at_points=float(ml.get('general') or 0.0))   # core 1.0.17: the small table behind a play's "UR against expected"
    return _stamp(release, key=key, scored=True, expected_unstable_rate=eur, map=dict(A['map'], ar_own=_ar_own(rd)), levels_grid=T['levels'], expected={_bid(B, b): [float(x) for x in v] for b, v in T['boards'].items()}, map_level=ml, map_level_low_confidence=low, claimed=claimed, counts=counts, notes_detail=notes, notes=_columns(out), **({'alike': _alike_numbers(B, ml, claimed, counts, len(rd['note_idx']), tap_bpm)} if B.get('map_alike') else {}))
def _arrays(entry, B, REL):
    """the map side score_play needs, back from a (possibly JSON-stored) map entry"""
    N = _records(entry['notes']); SKB = B['skill_boards']; idx = [r['note_idx'] for r in N]; sl = [r for r in N if r.get('tail_reading') is not None]
    rd = dict(note_idx=idx, rate=expect._rate(N), od=np.array([r['od_eff'] for r in N], np.float32), r10=np.array([r['knee_r10'] for r in N], float), claim_miss=np.array([[r['claim_miss_' + _bid(B, b)] for b in SKB] for r in N], float), claim_timing=np.array([[r['claim_timing_' + _bid(B, b)] for b in SKB] for r in N], float))
    sld = dict(note_idx=[r['note_idx'] for r in sl], tail_eta=np.array([r['tail_reading'] for r in sl], float), tick_eta=np.array([r['tick_reading'] for r in sl], float), ticks=np.array([r['ticks_and_repeats'] for r in sl], float))
    sk = dict(notes=[dict(note_idx=r['note_idx'], st_member=r['st_member'], split_share=r['split_share']) for r in N]); names = {b['id']: b['name'] for b in B['boards']}; return rd, sld, sk, dict(boards={names[k]: np.array(v, float) for k, v in entry['expected'].items()})
def score_play(osr_bytes, osu_bytes, release, map_entry=None, notes=True, keep_map_entry=False):
    """One play. Judges it, and values it on every board against the map entry (made here if none is passed; pass the cached one to keep this call fast).
    reasons: a list; empty = nothing in the two files stands against the play. Reasons that depend on facts outside the files are added by levels()."""
    REL, B = release['rulers'], release['boards']; J = judge.judge_play(osr_bytes, osu_bytes, release['mods']); h = J['header']; res = _stamp(release, header=h, boards={}, notes={})
    if not h['judged']: return res
    key = [h['map_sha256'], h['key_mods'], h['key_settings']]; res['map_key'] = key
    if map_entry is None:
        map_entry = score_map(osu_bytes, h['key_mods'], h['key_settings'], release)
        if keep_map_entry: res['map_entry'] = map_entry   # the entry this call had to make, handed back so the caller can store it
    if list(map_entry.get('key') or []) != key or map_entry.get('model') != release['model'] or map_entry.get('core_version') != CORE_VERSION: raise ValueError('the map entry is for another map, mod combination, model release or code version')
    if not map_entry.get('scored'): h['reasons'] += [r for r in map_entry.get('reasons', ['no_notes']) if r not in h['reasons']]; return res
    rd, sl, sk, table = _arrays(map_entry, B, REL); V = playmod.play_values(J, sk, rd, sl, table, REL, B); complete = V['complete']
    if not complete and 'failed' not in h['reasons']: h['reasons'].append('incomplete')
    res['boards'] = {_bid(B, b): {k: _f(x) for k, x in v.items()} for b, v in V['boards'].items()} if complete else {}
    if complete and not h.get('failed') and not h.get('no_fail'): res['stats'] = statsmod.play_stats(_records(map_entry['notes']), {x['note_idx']: x for x in J['notes']}, V['kind'], playmod.KIND_ORDER, h, map_entry.get('map') or {}, dict(statsmod.DEFAULTS, **(B.get('skill_stats') or {})), comfort=dict(kinds=list(REL['kinds']), intercept=B['timing_line']['intercept'], kappa=B['timing_line']['kappa'], limit_positions=B.get('limit_positions') or {}, soft=float((REL.get('limits') or {}).get('soft') or 0.75)))   # the skill pages' block: counts and sums only (1.0.7); none for a failed play or a No Fail play (iyc 2026-11-30)
    if notes:
        by = {x['note_idx']: x for x in J['notes']}
        rows = []
        for j, i in enumerate(rd['note_idx']): x = dict(by[i]); x.update({'kind_' + k: (_f(V['kind'][j, q]) if x['judgement'] == 0 else None) for q, k in enumerate(playmod.KIND_ORDER)}); rows.append(x)
        res['notes'] = _columns(rows)
    return res
def estimate(map_entry, player_levels, release):
    """What a player can expect from a map they have not played (any mod combination: score the map under those mods first; no play is needed for that).
    map_entry: a score_map result. player_levels: {board id: the player's display level in points} (levels()'s 'level'; boards left out or None are skipped).
    Per board: counts (would a full play count on the board), map_level and its low-confidence mark, expected_marks_lost (what a player of that level is expected to lose),
    and the value the play would get: value_as_expected (exactly that much lost; this sits a little under the player's level, further under the less the board has on the
    map), value_half_the_marks (a good run: half of it lost) and value_clean (nothing lost: the map's level). A value above the player's level is what moves the level up.
    Estimates, not measurements: once the map is played, score_play measures. Costs a few thousandths of a second."""
    B = release['boards']; g = B['level_grid']; G = np.arange(g['low'], g['high'] + 0.01, g['step']); PTS = B['points']['per_level']; REF = B['points']['reference_level']; fl = B.get('value_floor_points'); out = {}
    if not map_entry.get('scored'): return _stamp(release, key=map_entry.get('key'), scored=False, reasons=list(map_entry.get('reasons') or []), boards={})
    for b in B['boards']:
        bid = b['id']; lv = (player_levels or {}).get(bid)
        if lv is None or bid not in map_entry['expected']: continue
        tb = np.asarray(map_entry['expected'][bid], float); lw = np.log(np.maximum(tb, 1e-12)); v = float(np.clip(lv / PTS + REF, G[0], G[-1])); j = int(np.clip(np.searchsorted(G, v), 1, len(G) - 1)); fr = (v - G[j - 1]) / g['step']; E = float(np.exp(lw[j - 1] + fr * (lw[j] - lw[j - 1])))
        val = lambda lost: _f(max(float(fl), x) if fl is not None else x) if (x := expect.value_from_table(tb, lost, B['evidence_fraction'][b['name']], B)) is not None else None
        out[bid] = dict(counts=map_entry.get('counts', {}).get(bid), map_level=map_entry['map_level'][bid], low_confidence=map_entry.get('map_level_low_confidence', {}).get(bid, False), player_level=_f(float(lv)), expected_marks_lost=_f(E), value_as_expected=val(E), value_half_the_marks=val(E / 2), value_clean=val(0.0))
    return _stamp(release, key=map_entry['key'], scored=True, boards=out)
def expected_timing(map_entry, levels, release):
    """How wide the model expects timing to be on every note of a map, and the accuracy and unstable rate it expects over the map, at given levels (core 1.0.15; asked by
    iyc 2026-12-01 through the app session's round 8). map_entry: a score_map result (notes='scoring' is enough). levels: one number of points for every board (a
    reference level), or {board id: points} (a player's own levels; levels()'s 'level'). See expect.expected_timing for the fields and the rule for which level sets a
    note. A few thousandths of a second per call, so call it again when the level changes."""
    if not map_entry.get('scored'): return _stamp(release, key=map_entry.get('key'), scored=False, reasons=list(map_entry.get('reasons') or []))
    if list(map_entry.get('key') or []) and (map_entry.get('model') != release['model'] or map_entry.get('core_version') != CORE_VERSION): raise ValueError('the map entry is for another model release or code version')
    out = expect.expected_timing(_records(map_entry['notes']), levels, release['rulers'], release['boards']); return _stamp(release, key=map_entry['key'], scored=True, levels=levels, **out)
def expected_by_skill(map_entry, levels, release, play=None):
    """What each skill board expects to count on every note of a map, for misses and for timing, at given levels, and what no skill board holds (round 14, iyc
    2026-12-10: "the core should do it"). map_entry: a score_map result (notes='scoring' is enough). levels: one number of points for every board, or {board id: points}
    (a player's own levels). play: a score_play result of a play of this map (with its notes), for the row 'what the misses really made before this note add'; without it
    that row is left empty. See expect.expected_by_skill for the fields. Works from fields the map entry already holds; nothing in score_map changes."""
    if not map_entry.get('scored'): return _stamp(release, key=map_entry.get('key'), scored=False, reasons=list(map_entry.get('reasons') or []))
    if list(map_entry.get('key') or []) and (map_entry.get('model') != release['model'] or map_entry.get('core_version') != CORE_VERSION): raise ValueError('the map entry is for another model release or code version')
    N = _records(map_entry['notes']); pl = None
    if play is not None and play.get('notes'):
        if list(play.get('map_key') or []) != list(map_entry.get('key') or []): raise ValueError('the play is of another map or mod combination')
        by = {r['note_idx']: r for r in _records(play['notes'])}; pl = dict(missed=[bool(by.get(r['note_idx'], {}).get('judgement') == 0) for r in N], err_ms=[by.get(r['note_idx'], {}).get('hit_err_ms') if by.get(r['note_idx'], {}).get('judgement') not in (0, None) else None for r in N])
    out = expect.expected_by_skill(N, levels, release['rulers'], release['boards'], play=pl); return _stamp(release, key=map_entry['key'], scored=True, levels=levels, **out)
FIT_WANTS = dict(rule_version=1, map_statuses=['ranked', 'approved'], signed_in_needed=True, header_reasons_allowed=[], harmless_mods_left_out=['NF'], read_mods_left_out=['DA'], standard_mod_settings_only=True, map_file_travels=False)   # used when the release has no 'fit_wants' block
def export_wanted(header, facts, release):
    """Can the fit use this play (asked by iyc 2026-11-30 03:44: the app's exporter sends only what the fit will use, and the rule lives in the core and the release).
    header: a stored score_play header. facts: this play's {'map_status': a word or lazer's own number, 'signed_in': True | False}, the same the app passes to levels (None = not known).
    Returns wanted (True | False), map (should the beatmap file travel with the play), reasons (why not; empty when wanted) and rule_version. The settings are the release's
    boards.json 'fit_wants'. The fit takes less than levels counts: besides everything that keeps a play out of the levels, plays with No Fail, with Difficulty Adjust, or with a
    speed other than the standard one stay out (iyc 2026-11-30 03:36 to 03:41: osu!'s own ranked standard, and No Fail out of the fit although it is harmless for ranking players).
    Reason codes: the header's own (failed, incomplete, fun_mod, too_short, mode, unreadable ...), map_status_unknown, map_status, signed_out, and three of the fit's:
    no_fail, mod_left_out (a mod the model reads but the fit leaves out), mod_settings (a mod the model reads at a setting other than its standard one)."""
    B = release['boards']; W = dict(FIT_WANTS, **(B.get('fit_wants') or {})); ok = set(W['header_reasons_allowed']); r = [x for x in (header.get('reasons') or []) if x not in ok]
    if not header.get('judged', True) and not r: r.append('unreadable')
    nf = header.get('no_fail'); nf = ('NF' in re.findall(r'[A-Z]{2}', header.get('mods_played') or '')) if nf is None else nf   # headers from before core 1.0.12 have no no_fail
    if nf and 'NF' in W['harmless_mods_left_out']: r.append('no_fail')
    if set(re.findall(r'[A-Z]{2}', header.get('key_mods') or '')) & set(W['read_mods_left_out']): r.append('mod_left_out')
    if W['standard_mod_settings_only'] and header.get('key_settings'): r.append('mod_settings')
    st = (facts or {}).get('map_status'); st = B.get('map_status_names', {}).get(str(st), st) if isinstance(st, int) and not isinstance(st, bool) else st
    if st is None: r.append('map_status_unknown')
    elif st not in set(W['map_statuses']): r.append('map_status')
    if W['signed_in_needed'] and (facts or {}).get('signed_in') is False: r.append('signed_out')
    return _stamp(release, wanted=not r, map=bool(W['map_file_travels']) and not r, reasons=r, rule_version=W['rule_version'])
def cursor_trace(osr_bytes, osu_bytes, release):
    """The cursor's whole track in one replay with speed, acceleration and jerk at every frame (iyc 2026-11-30), made on demand for the Play inspector; about 0.03 s and
    0.7 MB as JSON, so not something to store. See judge.cursor_trace for the fields. traced False (with error) when the files cannot be read."""
    try: return _stamp(release, traced=True, **judge.cursor_trace(osr_bytes, osu_bytes))
    except Exception as e: return _stamp(release, traced=False, error=repr(e)[:160])
def skill_stats(groups, release, levels=None):
    """The numbers of the app's skill pages (asked by iyc 2026-11-29). groups: [{'id': ..., 'plays': [the 'stats' blocks of stored score_play results]}], e.g. one group per
    session and one for the whole range; the core adds each group's blocks together and returns every graph's numbers per group and board (definitions: stats.py, FIELDS.md).
    levels: optional {group id: {'aim': level in points}}: gives the expected misses beside the actual ones in Aim's misses by difficulty."""
    return _stamp(release, groups=statsmod.skill_stats(groups, release, levels), settings=dict(statsmod.DEFAULTS, **(release['boards'].get('skill_stats') or {})))
def _leaderboard(counted, B):
    """The leaderboard number of one board (decided by iyc 2026-11-29: a sum like pp; its settings are release data, boards.json 'leaderboard'): the best play per map
    and mod combination among the counted plays, ranked by value, each weighted decay^(rank - 1), added up. With value_field 'value_with_miss_rule' (iyc 2026-12-04) the value a play enters with is its value less 1% per miss past three: the miss rule lives only here, applied to every candidate play before the best per map is picked and the list is ranked. counted: (play, its board record) in play order. Returns the
    total now, the ranked entries, and the total after each counted play (put into the board's series by levels; it never goes down as plays are added). None when the release has no leaderboard block."""
    S = B.get('leaderboard')
    if not S: return None
    d = float(S['decay']); per = S.get('best_play_per', 'map_and_mods'); fld = S.get('value_field', 'value'); past = B.get('one_percent_per_miss_past', 3); best = {}; series = []; tot = 0.0; n = len(counted); W = d ** np.arange(n + 1); neg = np.empty(n + 1); m = 0
    for p, x in counted:   # neg[:m] holds minus the best values, smallest first (= the ranking); one insertion per new best, and the sum again only then
        h = p['header']['replay_sha256']; k = tuple(p['map_key']) if per == 'map_and_mods' else p['map_key'][0] if per == 'map' else h; val = round(float(x['value_before_rule']) * 0.99 ** max(x['misses'] - past, 0), 4) if fld == 'value_with_miss_rule' else float(x[fld]); o = best.get(k)   # the miss rule is worked out here from the play's value before it and its misses, so a record scored before core 1.0.16 enters the list the same way
        if o is None or val > o[0]:   # a tie keeps the earlier play
            if o is not None: i = int(np.searchsorted(neg[:m], -o[0], side='left')); neg[i:m - 1] = neg[i + 1:m]; m -= 1
            i = int(np.searchsorted(neg[:m], -val, side='right')); neg[i + 1:m + 1] = neg[i:m]; neg[i] = -val; m += 1; best[k] = (val, h, p, x); tot = float(-(neg[:m] @ W[:m]))
        series.append(tot)
    rk = sorted(best.values(), key=lambda t: (-t[0], t[1])); ranked = [dict(rank=i + 1, replay_sha256=t[1], value=t[0], value_before_rule=float(t[3]['value_before_rule']), misses=t[3]['misses'], weight=float(W[i]), adds=t[0] * float(W[i])) for i, t in enumerate(rk)]
    return dict(total=tot if ranked else None, entries=len(ranked), decay=d, best_play_per=per, value_field=fld, ranked=ranked, series=series)
def _timing_vs_expected(ps, boards, timing_tables, B, need):
    """A play's unstable rate against the one the model expects on that map under those mods (core 1.0.17; the app's round 10, B; decided by iyc 2026-12-05: the level
    before the play, shown as a ratio, and given for plays the levels do not count too). ps: the plays in time order; boards: levels()'s per-board results.
    The levels used are the player's display levels as they stood before the play (a board with no counted play yet falls back to General's; nothing before the play at
    all: no expected rate). ratio = unstable_rate / expected_unstable_rate (0.92 = 8% tighter than expected). few_plays_before: fewer counted General plays before this
    one than a display level needs, so the expectation rests on an early level. not_compared: 'failed' or 'incomplete' for a play that did not
    go through the whole map: the expectation is for the whole map, so there is none for it (the model session's choice)."""
    pos = {p['header']['replay_sha256']: i for i, p in enumerate(ps)}; S = {bid: [(pos[r['replay_sha256']], r['level']) for r in b['series']] for bid, b in boards.items()}; ptr = {bid: 0 for bid in S}; cur = {bid: None for bid in S}; cnt = {bid: 0 for bid in S}; out = []
    for i, p in enumerate(ps):
        for bid, ser in S.items():
            while ptr[bid] < len(ser) and ser[ptr[bid]][0] < i: cur[bid] = ser[ptr[bid]][1]; ptr[bid] += 1; cnt[bid] += 1
        tb = timing_tables.get(tuple(p['map_key'])); ur = p['header'].get('unstable_rate')
        if tb is None: continue
        cut = next((r_ for r_ in ('failed', 'incomplete') if r_ in p['header']['reasons']), None); ex, at = (None, None) if cut else expect.expected_ur_at(tb, dict(cur), B); out.append(dict(replay_sha256=p['header']['replay_sha256'], played_at_unix=p['header']['played_at_unix'], unstable_rate=ur, expected_unstable_rate=_f(ex), ratio=_f(ur / ex) if (ur and ex) else None, level_read_at=_f(at), few_plays_before=bool(cnt.get('general', 0) < need), not_compared=cut))
    return out
TREND = dict(min_points=8, min_days=14.0, window=5, max_points=3000)   # used when the release has no 'trend' block (decided by iyc 2026-12-05: at least 8 points over at least 14 days; best = the best median of five points in a row)
def trend(points, release, reference_time=None, lower_is_better=True):
    """Trend figures for any series of points over time (core 1.0.17; the app's round 10, C). points: [(time in unix seconds, value)], any order; None values are skipped.
    reference_time: the time the "then" figure is read at (iyc: the start of the time range chosen on the page); left out, the first point's time.
    The line is the median of the slopes between every pair of points (Theil-Sen), so one odd session does not tilt it. Returns points (how many were used), days (first to
    last), enough (at least min_points over at least min_days; when False every figure is None), per_month (the line's change over 30 days), at_reference (the line's
    value at reference_time), latest (the median of the last `window` points), best (the best median of `window` points in a row: lowest when lower_is_better) and best_time
    (the time of that window's last point). The settings used are returned as well."""
    S = dict(TREND, **(release['boards'].get('trend') or {})); P = sorted((float(t), float(v)) for t, v in points if v is not None and t is not None); n = len(P); days = (P[-1][0] - P[0][0]) / 86400.0 if n else 0.0; ok = n >= S['min_points'] and days >= S['min_days']
    if not ok: return _stamp(release, points=n, days=_f(days), enough=False, per_month=None, at_reference=None, latest=None, best=None, best_time=None, settings=S)
    T = np.array([p[0] for p in P]) / 86400.0; Y = np.array([p[1] for p in P])
    if n > S['max_points']: ix = np.unique(np.linspace(0, n - 1, S['max_points']).astype(int)); Tl, Yl = T[ix], Y[ix]
    else: Tl, Yl = T, Y
    i, j = np.triu_indices(len(Tl), 1); dt = Tl[j] - Tl[i]; good = dt > 0; slope = float(np.median((Yl[j] - Yl[i])[good] / dt[good])) if good.any() else 0.0; icpt = float(np.median(Y - slope * T)); w = int(S['window'])
    med = np.array([np.median(Y[a:a + w]) for a in range(n - w + 1)]); b = int(np.argmin(med) if lower_is_better else np.argmax(med)); rt = (float(reference_time) if reference_time is not None else P[0][0]) / 86400.0
    return _stamp(release, points=n, days=_f(days), enough=True, per_month=_f(30.0 * slope), at_reference=_f(icpt + slope * rt), latest=_f(float(np.median(Y[-w:]))), best=_f(float(med[b])), best_time=P[b + w - 1][0], lower_is_better=bool(lower_is_better), settings=S)
def levels(plays, tables, release, facts=None, as_of=None, timing_tables=None, also_statuses=None):
    """The display level per board (decided by iyc 2026-11-29: Elo-like; also the level the trainer uses), worked out anew from the whole list every time it is called.
    plays: stored score_play results (header, map_key, boards; the notes are not needed), in any order, repeats allowed (a replay counts once).
    tables: {(map sha256, mods, settings): the map entry's 'expected'} for those plays; a play whose table is missing is left out with the reason 'no_table'.
    facts: optional {replay_sha256: {'map_status': 'ranked' | 'loved' | ... or lazer's own number (1 = ranked ...), 'signed_in': True | False}} as the app knows them NOW;
    which statuses count is release data. When facts are passed, a play whose map status is None or missing gets the reason 'map_status_unknown' and does not
    count until it is known (iyc). With facts=None no status reason is added at all (for checks; the app always passes facts).
    timing_tables: optional {(map sha256, mods, settings): the map entry's 'expected_unstable_rate'}; with it the result has 'timing', one record per play whose table was
    passed, counted or not (see _timing_vs_expected).
    also_statuses: optional list of map status words (the names in boards.json 'map_status_names', e.g. ['loved', 'graveyard']) whose plays count as well in THIS call:
    the display level, its history, the leaderboard and everything made from them (iyc 2026-12-07 16:24: "ideally this button enables all functions for loved and
    graveyarded maps. but it does not effect which replays get sent to me"; export_wanted never follows it). Only statuses the release lists under 'addable_map_statuses'
    may be passed (iyc: "all maps"); another word raises ValueError. The model is fitted on ranked and approved maps only: levels from other maps are not trusted the
    same (iyc: "no and i will make that clear that the app session gives a disclaimer"). When also_statuses is passed, every series record and ranked leaderboard entry carries 'map_status' (None when
    no facts were passed) and 'outside_ranked' (True when the play counts only because of also_statuses), and the result carries 'counted_map_statuses'; without it the
    result is as it was before.
    as_of: a time (unix seconds); only plays up to it are used. Returns per board: the level after every counted play, the level now, how many plays count, enough or not, and 'leaderboard' (the pp-like sum of the best plays, see _leaderboard)."""
    B = release['boards']; DL = B['display_level']; Q = DL['speed_q']; DOWN = DL['down']; P0 = DL['start_unsureness_P0']; g = B['level_grid']; G = np.arange(g['low'], g['high'] + 0.01, g['step']); PTS = B['points']['per_level']; REF = B['points']['reference_level']; EF = B['evidence_fraction']
    okst0 = set(B.get('counting_map_statuses', ['ranked', 'approved'])); also = [str(x) for x in (also_statuses or [])]; notok = [x for x in also if x not in okst0 and x not in set(B.get('addable_map_statuses', []))]; okst = okst0 | set(also); stat = {}; need = B.get('display_level_min_plays', 20); ps = sorted((p for p in plays if p.get('boards') and (as_of is None or p['header']['played_at_unix'] <= as_of)), key=lambda p: (p['header']['played_at_unix'], p['header']['replay_sha256'])); out = {}; why = {}; seen = set()
    if notok: raise ValueError('map statuses the release does not allow to be added: %r' % notok)
    ps = [p for p in ps if not (p['header']['replay_sha256'] in seen or seen.add(p['header']['replay_sha256']))]   # the same replay passed twice counts once; equal play times are ordered by hash, so the order passed in never matters
    for p in ps:
        r = list(p['header']['reasons']); f = (facts or {}).get(p['header']['replay_sha256'])
        if facts is not None and (f is None or f.get('map_status') is None): r.append('map_status_unknown')   # iyc 2026-11-29: a play does not count until its map's status is known
        if f is not None:
            st = f.get('map_status'); st = B.get('map_status_names', {}).get(str(st), st) if isinstance(st, int) and not isinstance(st, bool) else st   # lazer's own number or the word
            stat[p['header']['replay_sha256']] = st
            if st is not None and st not in okst: r.append('map_status')
            if f.get('signed_in') is False: r.append('signed_out')
        if tuple(p['map_key']) not in tables: r.append('no_table')   # the caller did not pass this play's map table: left out, and said so
        why[p['header']['replay_sha256']] = r
    for b in B['boards']:
        bid = b['id']; f = EF[b['name']]; v = None; P = P0; series = []; lbp = []
        for p in ps:
            x = p['boards'].get(bid)
            if x is None or not x['counts'] or why[p['header']['replay_sha256']]: continue
            lbp.append((p, x))
            lw = np.log(np.maximum(np.asarray(tables[tuple(p['map_key'])][bid], float), 1e-12)); vp = x['value_before_rule'] / PTS + REF
            if v is None: v = vp
            j = int(np.clip(np.searchsorted(G, v), 1, len(G) - 1)); fr = (v - G[j - 1]) / g['step']; E = float(np.exp(lw[j - 1] + fr * (lw[j] - lw[j - 1]))); s = max(float(-(lw[j] - lw[j - 1]) / g['step']), 1e-3); gr = f * (E - x['marks_lost']) * s; I = f * E * s * s
            if gr < 0: gr *= DOWN
            nv = v + P * gr / (1 + P * I); nv = min(nv, max(v, vp)) if nv > v else max(nv, min(v, vp)); P = P / (1 + P * I) + Q; v = nv; series.append(dict(replay_sha256=p['header']['replay_sha256'], played_at_unix=p['header']['played_at_unix'], level=PTS * (v - REF), **(dict(map_status=stat.get(p['header']['replay_sha256']), outside_ranked=stat.get(p['header']['replay_sha256']) is not None and stat.get(p['header']['replay_sha256']) not in okst0) if also else {})))
        lb = _leaderboard(lbp, B)
        if lb is not None:
            for e_ in (lb['ranked'] if also else []): e_['map_status'] = stat.get(e_['replay_sha256']); e_['outside_ranked'] = e_['map_status'] is not None and e_['map_status'] not in okst0
            for rec, t in zip(series, lb.pop('series')): rec['leaderboard'] = t   # the leaderboard total after that play, beside the level after it
        out[bid] = dict(level=series[-1]['level'] if series else None, plays_counted=len(series), enough=len(series) >= need, sureness=None if not series else 1.0 / P, series=series, leaderboard=lb)
    more = {} if timing_tables is None else dict(timing=_timing_vs_expected(ps, out, timing_tables, B, need))
    return _stamp(release, as_of=as_of, **(dict(counted_map_statuses=sorted(okst)) if also else {}), boards=out, reasons={k: v for k, v in why.items() if v}, **more)

# ---------------------------------------------------------------- core 1.0.23: the prediction call (predict.py). Player modelling feeds predictions only: nothing here changes a score, a level or a board (iyc 2026-12-15)
def _pred_settings(release):
    REL, B = release['rulers'], release['boards']; S = predictmod.settings(REL, B); S['limit_spread'] = {n_: float(v.get('spread') or 3.5) for n_, v in (((REL.get('table16') or {}).get('limits') or {}).get('limits') or {}).items()}; return S
def _pred_read(map_entry, release):
    """the map entry's notes as the prediction call reads them, with the map's sliders and the rate of play"""
    if not map_entry.get('scored'): raise ValueError('the map entry is not scored')
    REL, B = release['rulers'], release['boards']; N = map_entry['notes']; N = N if isinstance(N, dict) else _columns(N)
    if 'own_acl' not in N: raise ValueError('the map entry was made by a release or a core without the prediction call\'s inputs: score the map again')
    f = lambda k: np.array([np.nan if v is None else v for v in N[k]], float); SKB = B['skill_boards']; kind = REL['kinds'][0]
    read = dict(note_idx=[int(i) for i in N['note_idx']], eta={kind: f('hard_' + kind) - B['anchors'][kind]}, snc=f('timing_reading') - B['anchors']['timing'], r10=f('knee_r10'), ln=f('run_ln'), dist=f('run_dist'), head=np.array(N['slider_head'], bool), od=f('reading_od'), st_length=f('chain_length'),
                limits={nm: f(key) for nm, key in rulers.LIMIT_KEYS.items() if key in N}, own={k: f('own_' + k) for k in OWN_FIELDS}, boards=list(SKB), claim_miss=np.column_stack([f('claim_miss_' + _bid(B, b)) for b in SKB]), claim_timing=np.column_stack([f('claim_timing_' + _bid(B, b)) for b in SKB]))
    tr = N.get('tail_reading') or [None] * len(read['note_idx']); isl = [j for j, v in enumerate(tr) if v is not None]
    sliders = dict(note_idx=[read['note_idx'][j] for j in isl], tail_eta=np.array([N['tail_reading'][j] for j in isl], float), tick_eta=np.array([N['tick_reading'][j] for j in isl], float), ticks=np.array([N['ticks_and_repeats'][j] or 0.0 for j in isl], float))
    return read, sliders, float((map_entry.get('map') or {}).get('rate') or 1.0)
def _pred_play(map_entry, judged, played_ts, release):
    """one play as the prediction call takes it: judged = the judged play (judge.judge_play's result, or dict(notes=[rows with note_idx, judgement, hit_err_ms, reached, tail_dropped, ticks_missed]))"""
    read, sliders, rate = _pred_read(map_entry, release); rows, y, q, reached = playmod.play_arrays(judged, dict(note_idx=read['note_idx'], od=read['od'])); by = {int(x['note_idx']): x for x in judged['notes']}
    err = np.array([np.nan if x.get('hit_err_ms') is None else x['hit_err_ms'] for x in rows], float); jd = np.array([np.nan if x.get('judgement') is None else x['judgement'] for x in rows], float)
    return dict(read=read, y=np.asarray(y, bool), err=err, judgement=jd, ts=played_ts, rate=rate, sliders=sliders, tail=np.array([float((by.get(int(i)) or {}).get('tail_dropped') or 0) for i in sliders['note_idx']], float), ticks_missed=np.array([float((by.get(int(i)) or {}).get('ticks_missed') or 0) for i in sliders['note_idx']], float), complete=bool(reached.all()))
def played_result(map_entry, judged, release):
    """what was played, in the prediction's own terms: accuracy (note results only), misses, 100s, 50s, unstable rate, dropped tails, missed ticks. Keep it with the play beside what predict() said for it: the two make "played less predicted"."""
    p = _pred_play(map_entry, judged, None, release); y = p['y']; j = p['judgement']; ee = p['err'][~y & np.isfinite(p['err'])]
    n3, n1, n5 = int((j == 300).sum()), int((j == 100).sum()), int((j == 50).sum()); tails = float(len(p['sliders']['note_idx'])); ticks = float(np.asarray(p['sliders']['ticks'], float).sum()) if tails else 0.0
    ga = float(game_rules.accuracy(n3, n1, n5, len(y) - n3 - n1 - n5, tails - float(p['tail'].sum()), tails, ticks - float(p['ticks_missed'].sum()), ticks))   # core 1.0.25: the game's own accuracy of the play as judged (slider ends and ticks counted; spinners not), to hold against a prediction's game_accuracy
    return dict(notes=int(len(y)), misses=int(y.sum()), n100=n1, n50=n5, accuracy=float(100.0 * (300 * n3 + 100 * n1 + 50 * n5) / (300.0 * max(len(y), 1))), game_accuracy=ga, ur=float(10.0 * ee.std()) if len(ee) > 1 else None, tails_dropped=float(p['tail'].sum()), ticks_missed=float(p['ticks_missed'].sum()), complete=p['complete'])
def own_numbers(plays, release):
    """A player's own numbers for the prediction call, from the player's plays. plays = [dict(map_entry=, judged=, played_ts=)], complete plays only (a play that stops early says nothing about the notes not reached). The rulers stay fixed. Plain numbers and lists: keep it as JSON and make it again as plays come in (seconds to minutes; not on every play)."""
    S = _pred_settings(release); P = [_pred_play(p['map_entry'], p['judged'], p.get('played_ts'), release) for p in plays]; P = [p for p in P if p['complete']]
    if not P: raise ValueError('no complete play to size the own numbers on')
    own = predictmod.own_numbers(P, S); own.update(model=release['model'], core_version=CORE_VERSION); return own
def predict(map_entry, own, release, earlier_attempts=None, next_attempts=3, by_skill=False, all_stages=False):
    """A play of this map by this player, before it is played. Returns expected_at_these_levels and predicted_for_this_player (misses, n100, n50, accuracy, ur, tails_dropped, ticks_missed; with by_skill the expected marks lost per skill), notes_past_limits, and, given earlier_attempts (the player's earlier attempts at this map and mods, each dict(accuracy=, misses=, ur=) of played less predicted_for_this_player), next_attempts: accuracy, misses and unstable rate for the next attempts.
    Core 1.0.25: both sides also carry game_accuracy (the game's own accuracy, with slider ends and ticks); confidence = dict(level 'normal' or 'low', reasons): low for a rate of play the model was not fitted on (anything but the map's own speed and Double Time); an earlier attempt that has no prediction is passed as None (or with a measure None): it is counted as an attempt and left out of the map's own offset."""
    if own.get('model') != release['model'] or own.get('core_version') != CORE_VERSION: raise ValueError('the own numbers are for another model release or code version: make them again')
    S = _pred_settings(release); read, sliders, rate = _pred_read(map_entry, release); P = predictmod.predict(read, own, S, rate=rate, sliders=sliders, by_skill=by_skill); F, Z = predictmod.STAGES[0], predictmod.STAGES[-1]
    out = _stamp(release, key=map_entry.get('key'), expected_at_these_levels=P[F], predicted_for_this_player=P[Z], notes_past_limits=P['notes_past_limits'], confidence=P['confidence'])
    if all_stages: out['stages'] = {st: P[st] for st in predictmod.STAGES}
    if earlier_attempts is not None: out['next_attempts'] = predictmod.next_attempts(P[Z], list(earlier_attempts), count=int(next_attempts), A=release['boards'].get('attempts'))
    return out
def player_shape(plays, release):
    """A description for a player's page (it feeds no score, level or prediction): per skill board the misses made over the misses expected on the notes the board claims, under the level that moves with time. plays as for own_numbers."""
    S = _pred_settings(release); P = [_pred_play(p['map_entry'], p['judged'], p.get('played_ts'), release) for p in plays]; return predictmod.player_shape([p for p in P if p['complete']], S)
def own_learning(history, release):
    """A description for a player's page: how much a repeat of a map is worth to this player against the average (1 = as the average). history = the player's plays, each dict(earlier_attempts=<attempts at the same map and mods before it>, accuracy=, misses=, ur= of played less predicted_for_this_player)."""
    return predictmod.own_learning(list(history), A=release['boards'].get('attempts'))
