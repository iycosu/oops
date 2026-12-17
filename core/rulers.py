"""core/rulers.py - oO!ps scoring core, part 2c: one map's notes read on the rulers.

    read_map(map_result, skills_result, release) -> per note: how hard it is on each of the five miss kinds, its timing reading and knee pieces, each board's claim on it

map_result = mapnotes.map_notes(...), skills_result = skills.skill_scores(...), release = the release's rulers.json as a dict. Everything here is about the map and the mods
only: read clean (carry-over inputs at their clean values, fit-only terms off). Needs numpy. The arithmetic is b13_notes.py's, note
for note; checked against the stored board notes (test_rulers.py)."""
import math
import numpy as np
import inputs as IN
RULERS_FORMAT_VERSION = 1
L1 = lambda v: np.log1p(np.clip(np.nan_to_num(np.asarray(v, float)), 0, None))
def overlap(x, y, appear, t, r):
    """how much of a note's circle is covered by an earlier note that is not yet hit when it appears (v7s22.py): (the largest cover by a note further back, the cover by the note just before)"""
    n = len(x); far = np.zeros(n, np.float32); adj = np.zeros(n, np.float32)
    for a in range(1, n):
        b = a - 1; ri = r[a]
        if not ri > 0: continue
        while b >= 0 and a - b <= 60:
            if t[b] <= appear[a]: break
            d = math.hypot(x[a] - x[b], y[a] - y[b])
            if 0.3 * ri <= d < 2 * ri:
                c = 1 - d / (2 * ri)
                if a - b == 1: adj[a] = c
                elif c > far[a]: far[a] = c
            b -= 1
    return far, adj
STATE_SCORES = {'Aim': 'aim_effort', 'Cursor control': 'ac_score', 'Speed': 'sp_score', 'Streams': 'st_score', 'Spaced streams': 'ss_score', 'Finger control': 'fc_score', 'Slider tech': 'sl_score', 'Reading': 'rd_score'}
def clean_state_value(name, Z, in_log, other):
    """An extra miss input as the core reads it. The state inputs of fit v15 (a note's difficulty counted apart by what came before it in the play; fit-runner
    setup.extra_miss_inputs) are read with no miss before the note: the switch 'no miss in the 200 notes before' is on, its eight skill scores are the note's own (the
    miss rulers' input columns Z), and everything of 'a miss in the 16 notes before' is 0. Any other input: `other` (its own value), or an error when there is none."""
    C_, R_ = 'no miss in the 200 notes before', 'a miss in the 16 notes before'
    if name == 'state: ' + C_: return np.ones(Z.shape[0])
    if name == 'state: ' + R_ or name.startswith(R_ + ' x '): return np.zeros(Z.shape[0])
    if name.startswith(C_ + ' x ') and name[len(C_) + 3:] in STATE_SCORES: return np.asarray(Z[:, in_log.index(STATE_SCORES[name[len(C_) + 3:]])], np.float64)
    if other is None: raise ValueError('unknown extra miss input %r' % name)
    return other
def state_parts(wx, MX, Z, in_log):
    """What the two states of the play are worth in one kind of miss reading, per note: (clean, recent). clean = the switch 'no miss in the 200 notes before' and its eight skill
    scores (this is inside the reading the core gives, which is the clean one); recent = the same for 'a miss in the 16 notes before' (not in the reading). With them
    expect.expected_marks reads a note in each state by how likely the state is at the level looked at, as it does for the misses of the notes before."""
    C_, R_ = 'no miss in the 200 notes before', 'a miss in the 16 notes before'; n = Z.shape[0]; dc = np.zeros(n); dr = np.zeros(n)
    for name, st_ in MX.items():
        for tag, acc in ((C_, dc), (R_, dr)):
            if name == 'state: ' + tag: acc += wx[st_['at']]
            elif name.startswith(tag + ' x ') and name[len(tag) + 3:] in STATE_SCORES: acc += wx[st_['at']] * np.asarray(Z[:, in_log.index(STATE_SCORES[name[len(tag) + 3:]])], np.float64)
    return dc, dr
LIMIT_KEYS = {'stream limit': 'limit_stream', 'jump limit': 'limit_jump', 'burst limit': 'limit_burst'}   # the names a map entry's notes carry the three limits under
def added_timing_inputs(r10, ln, dist, beats):
    """The timing inputs fit v15 added (fit-runner setup.trial_inputs, the same arithmetic), per note. r10: tap rate / 10; ln: log of the run's length; dist: distance from the note
    before in circle diameters; beats: the gap before the note in beats of the map's tempo (nan where unknown). Also the three kinds of note the limits apply to."""
    run = ln >= 0.807; sd = ~run; close = dist < 2; off = np.isfinite(beats) & (beats > 0.05) & (beats <= 2.0) & (np.abs(beats * 4 - np.round(beats * 4)) > 0.08); third = off & (np.abs(beats * 3 - np.round(beats * 3)) <= 0.06); fade = 1 / (1 + np.exp((r10 - 18.0) / 1.5))
    return {'off the grid, thirds': third * fade, 'off the grid, other': (off & ~third) * fade, 'single or double, slow': sd / (1 + np.exp((r10 - 7.5) / 0.7))}, {'stream limit': run & close, 'jump limit': ~close, 'burst limit': (~run) & close}
def _read_map_base(map_result, skills_result, rel, tempo=None):
    feats = {r['note_idx']: r for r in map_result['notes'] if r['obj_type'] < 2}; sk = sorted(skills_result['notes'], key=lambda r: r['note_idx']); n = len(sk); idx = [r['note_idx'] for r in sk]; mods = map_result['key'][1]
    col = lambda c: np.array([np.nan if r.get(c) is None else r[c] for r in sk], dtype=np.float64); fcol = lambda c, typ=np.float64: np.array([np.nan if feats[i].get(c) is None else feats[i][c] for i in idx], dtype=typ)
    IN_LOG, IN_RAW, CARRY = rel['inputs']['in_log'], rel['inputs']['in_raw'], rel['inputs']['carry']; NAMES_IN = IN_LOG + IN_RAW; nz = len(NAMES_IN); iac = IN_LOG.index('ac_score'); jfc = IN_LOG.index('fc_score'); KINDS = rel['kinds']; S = rel['boards']; KJ = rel['knee']
    frame = IN.piece_frame(map_result, skills_result); NEWM, NEWT, EX = IN.standard_inputs(frame, rel); Nm = NEWM.astype(np.float64); Nt = NEWT.astype(np.float64); nm = NEWM.shape[1]; nt = NEWT.shape[1]
    ss = col('split_share').astype(np.float32); ac = col('ac_score').astype(np.float32); ac_keep = ((1 - ss) * ac).astype(np.float32); ss_ac = (ss * ac).astype(np.float32)
    far, adj = overlap(fcol('x_px', np.float32).astype(float), fcol('y_px', np.float32).astype(float), fcol('appear_real_ms'), fcol('t_exact_real_ms'), fcol('radius_px', np.float32).astype(float))
    head = fcol('obj_type') == 1; hf = head.astype(float); od = fcol('od_eff', np.float32).astype(float); vis = fcol('vis_ms', np.float32).astype(float); m_hd = np.nan_to_num(fcol('m_hd'))
    Z = np.c_[L1(np.column_stack([col(c) for c in IN_LOG])), np.column_stack([col(c) for c in IN_RAW])]; Z[:, iac] = L1(ac_keep); ssac = L1(ss_ac); stl = col('st_length'); acl = Z[:, iac].copy()
    TERM = {'hd_on': (m_hd > 0).astype(float), 'ez_on': np.full(n, float('EZ' in mods)), 'hr_on': np.full(n, float('HR' in mods)), 'stamina': (L1(col('sp_score')) - rel['sp_mid']) * stl, 'lowar': (np.clip(vis, 550, 900) - 550) / 150, 'ov_far': far.astype(float), 'ov_adj': adj.astype(float)}
    out = dict(format_version=RULERS_FORMAT_VERSION, note_idx=idx, eta={}); n0m = nz + len(CARRY) + 1; n0t = nz + 1 + 4; JKF, JKD = n0t + nt, n0t + nt + 1; JC = [n0t + nt + 2 + j for j in range(12)]; MCO = rel['miss_carry_over']; CO = rel['timing_carry_over']
    Zm = Z.copy(); Zm[:, jfc] = EX['fc_miss']
    for nm_, jm in (rel.get('miss_added') or {}).items():   # fit v15: shared miss inputs written into the places of inputs that were cut (their place among the miss rulers' new inputs)
        if nm_ == 'visible time, fast side': Nm[:, jm] = np.clip((600.0 - vis) / 150.0, 0.0, 2.0)   # 0 while a note is visible for 600 ms or longer, +1 for every 150 ms less, flat from 300 ms down
        else: raise ValueError('unknown added miss input %r' % nm_)
    MX = rel.get('miss_extra') or {}; XV = {}
    if MX:   # fit v15: two more shared miss inputs, counted from their average over the fit's notes (fit-runner setup.extra_miss_inputs, the same arithmetic): the jump's distance and the time since the note before
        gx_ = fcol('gap_prev_ms'); gx_ = np.where(np.isfinite(gx_) & (gx_ > 0), gx_, 1000.0); XV = {'jump distance (log)': np.log1p(np.clip(EX['dist'].astype(np.float64), 0, None)), 'time since the note before (log)': np.log(np.clip(gx_, 50.0, 1500.0) / 200.0)}
        for nm_ in MX:
            if nm_ not in XV: XV[nm_] = clean_state_value(nm_, Zm, IN_LOG, None)
    AO_ = {}   # what approach rate itself adds to each reading (the low-AR term and the fast-side input; for timing the low-AR term and the visible-time input): the own comfort curve of the skill pages measures a player with these taken out (core 1.0.19)
    for kk in KINDS:   # misses: the five kind rulers, the 6 miss carry-over inputs at 0 (a constant per kind), the 5 timing-before inputs at their averages
        R = rel['miss'][kk]; w = np.array(R['w']); ck = float(sum(w[n0m + nm + q] * (0.0 - MCO[q]['mean']) / MCO[q]['sd'] for q in range(6)))
        eta = Zm @ w[:nz] + ssac * w[nz + len(CARRY)] + stl * R['stl'] + acl * R['acl'] + Nm @ w[n0m:n0m + nm] + ck
        for tm, sz in R['sizes'].items(): eta += TERM[tm] * sz
        for nm_, st_ in MX.items(): eta += R['wx'][st_['at']] * (XV[nm_] - st_['mean'])
        out['eta'][kk] = eta.astype(np.float32); AO_[kk] = (TERM['lowar'] * R['sizes'].get('lowar', 0.0) + sum(Nm[:, jm_] * w[n0m + jm_] for nm_, jm_ in (rel.get('miss_added') or {}).items() if nm_ == 'visible time, fast side')).astype(np.float32)
        if any(nm_.startswith('state: ') for nm_ in MX): dc_, dr_ = state_parts(R['wx'], MX, Zm, IN_LOG); out.setdefault('state_clean', {})[kk] = dc_.astype(np.float32); out.setdefault('state_recent', {})[kk] = dr_.astype(np.float32)
    RT = rel['timing']; wt_ = np.array(RT['w']); wh_ = np.array(RT['wh']); we = lambda j: wt_[j] + hf * wh_[j]   # timing: the cut ruler, its 12 carry-over inputs clean, the knee's rate part apart
    Zt = Z.copy(); Zt[:, jfc] = EX['fc_timing']; BT = np.c_[Zt, ssac, np.log(80 - 6 * od), np.zeros((n, 3)), Nt].astype(np.float32)
    TA = rel.get('timing_added') or {}; THO = rel.get('timing_head_only') or {}; LIMC = {}; ADDV = {}
    if TA or THO:   # fit v15: inputs that only exist on slider heads are measured from the slider-head average; added inputs sit in the places of inputs the timing ruler never used; the limits are kept apart (where they start depends on the level)
        for j_, st_ in THO.items(): j_ = int(j_); BT[:, j_] = np.where(head, (BT[:, j_].astype(np.float64) - st_['mean']) / st_['sd'], 0.0)
        gpv = fcol('gap_prev_ms'); tre = fcol('t_real_ms'); rate_ = float((map_result.get('map') or {}).get('rate') or 1.0); beats = np.full(n, np.nan)
        if tempo and tempo[1]: bl_ = np.array(tempo[1], np.float64)[np.maximum(0, np.searchsorted(np.array(tempo[0], np.float64), tre * rate_, 'right') - 1)]; beats = gpv * rate_ / bl_
        beats = beats.astype(np.float32).astype(np.float64)   # the fit keeps the gap in beats in 32-bit; a note sitting exactly on the line between on and off the grid must fall the same way here (4 of 517,542 notes did not, core check of 2026-12-08)
        VA, MASK = added_timing_inputs(EX['r10'].astype(float), EX['ln'].astype(float), EX['dist'].astype(float), beats)
        late = 0.0; WADD = {}
        for nm_, j_ in TA.items():
            WADD[nm_] = we(j_)
            if nm_ in MASK: LIMC[nm_] = WADD[nm_] * MASK[nm_]
            else: ADDV[nm_] = np.nan_to_num(VA[nm_].astype(np.float64))
            if j_ < BT.shape[1]: BT[:, j_] = 0.0 if nm_ in MASK else ADDV[nm_]
            elif nm_ not in MASK: late = late + ADDV[nm_] * WADD[nm_]
        for j_ in TA.values():   # an added input may sit in a place the knee used (the knee is out of fit v15): its weight is taken here and the knee's own arithmetic below then sees 0
            if j_ >= BT.shape[1]: wt_[j_] = 0.0; wh_[j_] = 0.0
    snc = (BT @ wt_[:JKF].astype(np.float32)).astype(np.float64) + hf * (BT @ wh_[:JKF].astype(np.float32)).astype(np.float64) + stl * RT['stl'] + acl * RT['acl'] + hf * RT['head']
    if TA or THO: snc = snc + late
    KM = RT.get('kind')   # fit v15, the kind constants (iyc 2026-12-07 11:09): close-together runs, spaced runs and jumps are each timed wider or tighter than close-together singles and doubles by the players' average of their own constants; slider heads have their own number
    if KM: run_ = EX['ln'].astype(float) >= 0.807; cl_ = EX['dist'].astype(float) < 2; snc = snc + np.where(head, 0.0, np.where(run_ & cl_, KM['close runs'], np.where(run_, KM['spaced runs'], np.where(~cl_, KM['jumps'], 0.0))))
    TC = rel.get('timing_carry')   # fit v15, the carry by tap rate (iyc 2026-12-07 09:43 "2. do it"): the ruler's spread is a hit's error after the carry from the note before is taken off, and fit v15 takes a different share off by tap rate and spacing. Where a note's carry is larger than the single carry the boards were calibrated with ('one'), its real error is wider: the reading is widened by sqrt((1 - one^2) / (1 - carry^2)). A note with no note within 2 s before it has no carry. A release with one carry for every note is unchanged.
    if TC:
        ed = TC['edges']; nbn = len(ed) - 1; lnc = EX['ln'].astype(float); cell = np.where(lnc < 0.807, 0, np.where(EX['dist'].astype(float) < 2, 1, 2)) * nbn + np.clip(np.searchsorted(ed, EX['r10'].astype(float), side='right') - 1, 0, nbn - 1); rho = np.clip(np.array(TC['table'], float)[cell], 0.0, 0.95); gpc = fcol('gap_prev_ms'); prevn = np.isfinite(gpc) & (gpc > 0) & (gpc <= 2000)
        snc = snc + np.where(prevn, 0.5 * np.log((1 - float(TC['one']) ** 2) / (1 - rho ** 2)), 0.0)
    for tm, sz in RT['sizes'].items(): snc += (TERM[tm[2:]] * hf if tm.startswith('h:') else TERM[tm]) * sz
    for J_, c_ in zip(JC, CO): snc += we(J_) * (0.0 - c_['mean']) / c_['sd']
    r10 = EX['r10'].astype(float); ln = EX['ln'].astype(float); u = r10 + KJ['c'] * ln; tap = EX['tap'].astype(float); cf = we(JKF) / KJ['fast']['sd'] * (ln >= KJ['burst_from_ln']); cd = we(JKD) / KJ['slow']['sd']; snc += -we(JKF) / KJ['fast']['sd'] * KJ['fast']['mean'] - cd * KJ['slow']['mean']
    out['limits'] = {k_: v_.astype(np.float32) for k_, v_ in LIMC.items()}
    out['ln'] = EX['ln'].astype(np.float32); out['dist'] = EX['dist'].astype(np.float32)   # for checks against the fit's pieces (fit-runner check_core.py): the log of the run's length and the distance from the note before in circle diameters
    if TA or THO: out['beats'] = beats.astype(np.float32)
    if rel.get('_trace'): out['_BT'] = BT.copy()   # for fit-runner's check_core.py: the timing ruler's input columns as the core made them
    out.update(snc=snc.astype(np.float32), u=u.astype(np.float32), r10=r10.astype(np.float32), tap=tap.astype(bool), cf=cf.astype(np.float32), cd=cd.astype(np.float32), head=head, od=od.astype(np.float32), st_length=stl)
    cut = S['demand_cutoffs']; AC = 'Cursor control' if 'Cursor control' in cut else 'Aim control'   # the board was Aim control up to fit v14 (iyc: renamed Cursor control from the next release); the release's own name is used
    dm = {'Aim': col('aim_score') / cut['Aim'], AC: ac_keep / cut[AC], 'Speed': col('sp_score') / cut['Speed'], 'Streams': col('st_score') / cut['Streams'], 'Spaced streams': col('ss_score') / cut['Spaced streams'] + ss_ac / cut[AC], 'Finger control': col('fc_score') / cut['Finger control'], 'Slider tech': col('sl_score') / cut['Slider tech'], 'Reading': col('rd_score') / cut['Reading']}
    dm = {k: np.clip(np.nan_to_num(np.asarray(v).astype(float)), 0, None) for k, v in dm.items()}; tot = sum(dm.values()); CM = {k: np.where(tot > 0, v / np.where(tot > 0, tot, 1), 0.0).astype(np.float32) for k, v in dm.items() if k != 'Slider tech'}   # miss claims: the skill's share of the note's demand
    names = NAMES_IN + ['ss_ac']; AVGJ = rel['claim_averages']; BZ = np.clip(np.c_[Zt, ssac] - np.array([AVGJ[n_] for n_ in names]), 0, None); wc = wt_[:nz + 1].copy(); wc[names.index('st_length')] += RT['stl']; wc[iac] += RT['acl']; whd = wc + wh_[:nz + 1]; moved = [j_ for j_ in list(TA.values()) + [int(j_) for j_ in THO] if j_ <= nz]; wc[moved] = 0.0; whd[moved] = 0.0; gp = {}; NN = list(rel['timing_new_inputs'])
    for k, v in S['timing_groups'].items(): ix = [names.index(x) for x in v]; gp[k] = np.where(head, BZ[:, ix] @ whd[ix], BZ[:, ix] @ wc[ix])   # timing claims: an input counts only where it is above its average
    jr = [j for j, n_ in enumerate(NN) if not (n_.startswith('after a rest') or n_.startswith('first note after') or n_.startswith('slider speed change') or n_.startswith('rhythm surprise'))]; gp['Reading'] = gp['Reading'] + sum(np.clip(Nt[:, j], 0, None) * we(n0t + j) for j in jr)
    jf = [j for j, n_ in enumerate(NN) if n_.startswith('rhythm surprise')]; gp['Finger control'] = gp['Finger control'] + sum(np.clip(Nt[:, j], 0, None) * we(n0t + j) for j in jf)
    tsz = lambda tm: TERM[tm] * (RT['sizes'].get(tm, 0.0) + hf * RT['sizes'].get('h:' + tm, 0.0)); gp['Streams'] = gp['Streams'] + np.clip(tsz('stamina'), 0, None); gp['Reading'] = gp['Reading'] + np.clip(tsz('lowar'), 0, None)
    AO_['timing'] = (tsz('lowar') + sum(Nt[:, j] * we(n0t + j) for j, n_ in enumerate(NN) if n_.startswith('visible time'))).astype(np.float32); out['ar_own'] = AO_
    TAC = rel.get('timing_added_claims') or {}; LREF = rel.get('limits') or {}   # fit v15: which board claims the timing an added input widens; a limit claims from where it starts at level 0
    for nm_, bd_ in TAC.items():
        if nm_ in LIMC: gp[bd_] = gp[bd_] + np.clip(LIMC[nm_], 0, None) * LREF['soft'] * np.logaddexp(0, (r10 - LREF['reference'][nm_]) / LREF['soft'])
        elif nm_ in ADDV: gp[bd_] = gp[bd_] + np.clip(ADDV[nm_] * WADD[nm_], 0, None)
    for j_, st_ in THO.items():
        if st_.get('board'): gp[st_['board']] = gp[st_['board']] + np.clip(BT[:, int(j_)].astype(np.float64) * wt_[int(j_)], 0, None)
    gp['Speed'] = gp['Speed'] + cf * KJ['s'] * np.logaddexp(0, (u - KJ['PA']) / KJ['s']) + cd * KJ['s2'] * np.logaddexp(0, (KJ['QA'] - r10) / KJ['s2']) * tap
    gp = {k: np.clip(v, 0, None) for k, v in gp.items()}; gt = sum(gp.values()); G0 = S['timing_nobodys_share']; CT = {k: (v / (gt + G0)).astype(np.float32) for k, v in gp.items()}
    X, p = float(S['tapping_split']['crossover_notes']), float(S['tapping_split']['power']); chain = np.clip(2 ** np.nan_to_num(np.asarray(stl, float)) - 1, 0, None); sh = (chain ** p / (chain ** p + X ** p)).astype(np.float32)   # Speed and Streams share their claims by depth in the chain
    for C in (CM, CT): tm_ = C['Speed'] + C['Streams']; C['Speed'] = (tm_ * (1 - sh)).astype(np.float32); C['Streams'] = (tm_ * sh).astype(np.float32)
    out['boards'] = list(S['skills']); out['claim_miss'] = np.stack([CM[k] for k in S['skills']], 1); out['claim_timing'] = np.stack([CT[k] for k in S['skills']], 1); return out

def hold_marks(ticks, ticks_missed, hold):
    """The fit's count of a slider's tick and repeat marks (iyc 2026-12-01 17:44: "the play should have full marks as described by the game for the boards, but ... a buzz
    slider that gets broken on shouldn't continue to deduct on the fit side"). On a hold (nothing on the slider needs travel) a break is one failure: the marks kept before it
    count, the first lost mark counts, the rest are left out. Every other slider keeps the game's marks. Returns (marks counted, marks lost). The judge keeps counts, not which
    mark was lost, so the lost marks are taken as the last ones."""
    t = np.nan_to_num(np.asarray(ticks, np.float64)); x = np.nan_to_num(np.asarray(ticks_missed, np.float64)); h = np.nan_to_num(np.asarray(hold, np.float64)) > 0
    lost = np.where(h, np.minimum(x, 1.0), x); return np.where(h, t - x + lost, t).astype(np.float32), lost.astype(np.float32)
def _read_sliders_base(map_result, skills_result, rel, client_stable=False):
    """One map's sliders read on the two slider rulers (tails, ticks), clean: the head read as hit, nothing carried over from the notes before (b13_values.slider_eta on
    sfit.py's inputs). Returns per slider: note_idx, the log-odds of a dropped tail and of a missed tick / repeat (before the line that ties them to the level), and how many
    ticks and repeats it has. client_stable: the one play-side fact the slider rulers read (which client the play was made on)."""
    frame = IN.piece_frame(map_result, skills_result); feats = {r['note_idx']: r for r in map_result['notes'] if r['obj_type'] < 2}; f = frame[frame.obj_type.values == 1]; n = len(f); idx = [int(i) for i in f.note_idx.values]; mods = map_result['key'][1]
    if n == 0: return dict(format_version=RULERS_FORMAT_VERSION, note_idx=[], tail_eta=np.zeros(0), tick_eta=np.zeros(0), ticks=np.zeros(0))
    full = [feats[i] for i in frame.note_idx.values]; far, adj = overlap([float(np.float32(r['x_px'])) for r in full], [float(np.float32(r['y_px'])) for r in full], [r['appear_real_ms'] for r in full], [r['t_exact_real_ms'] for r in full], [float(np.float32(r['radius_px'])) for r in full]); sel = frame.obj_type.values == 1
    g = lambda c: f[c].values.astype(float); n_check = np.array([feats[i]['n_check'] for i in idx], float); ball_len = np.array([np.float32(feats[i]['ball_len_r']) for i in idx], float); ball_rps = np.array([np.float32(feats[i]['ball_rps']) for i in idx], float); dur = np.array([float(np.sum(np.array(feats[i]['seg_dt_s'], np.float32))) for i in idx])
    nxt = np.clip(g('gap_next_ms') - 1000 * dur, 1, 5000); z = np.zeros(n); flag = lambda m: np.full(n, float(m in mods))
    F = {'head: missed': z, 'head: 100': z, 'head: 50': z, 'slider tech score (log)': np.log1p(g('sl_score')), 'path length (log radii)': np.log(np.clip(ball_len, 0.05, None)), 'duration (log s)': np.log(np.clip(dur, 0.01, None)), 'ball speed (log radii/s)': np.log(np.clip(ball_rps, 0.1, None)),
         'has ticks or repeats': (n_check > 1).astype(float), 'ticks and repeats (log)': np.log(np.clip(n_check, 1, None)), 'slider speed change': np.nan_to_num(g('p_rd_svc')), 'head: aim effort': g('aim_effort'), 'head: spaced streams': g('ss_score'), 'head: speed': g('sp_score'), 'head: stream-like': g('st_member'), 'head: finger control': g('fc_score'), 'head: reading': g('rd_score'), 'head: aim control': g('ac_score'),
         'gap before the head (log ms)': np.log(np.clip(g('gap_prev_ms'), 10, 5000)), 'time from the tail to the next note (log ms)': np.log(nxt), 'move out: aim exit': g('aim_exit'), 'move out: leaving speed': np.nan_to_num(g('p_exit_lvn')), 'circle size (radius px)': g('radius_px'), 'OD': g('od_eff'),
         'HD': flag('HD'), 'HR': flag('HR'), 'DT': flag('DT'), 'EZ': flag('EZ'), 'FL': flag('FL'), 'osu!stable': np.full(n, float(client_stable)), 'cover further back': far[sel].astype(float), 'cover just before': adj[sel].astype(float)}
    if 'sl_hold' in f.columns:   # fit v14's slider inputs
        lz = g('sl_lazy_rps'); hold = g('sl_hold'); aft = g('sl_after_ms'); arr = np.log1p(g('sl_arrive'))
        F.update({'least travel speed (log)': np.log1p(lz), 'least travel (log radii)': np.log1p(g('sl_lazy_r')), 'ticks and repeats needing travel (log)': np.log1p(g('sl_lazy_n')), 'tail travel (log radii)': np.log1p(g('sl_tail_r')),
                  'hold': hold, 'arrival speed (log)': arr, 'hold: arrival speed (log)': hold * arr, 'hold: stream-like head': hold * g('st_member'), 'hold: head speed': hold * g('sp_score'),
                  'next note within 120 ms of the end': (aft < 120).astype(float), 'next note: closeness under 120 ms': np.clip((120 - aft) / 120, 0, 1), 'follow gap (log)': np.log(np.clip(ball_rps, 0.1, None)) - np.log1p(lz)})
    def eta(R):
        e = np.zeros(n)
        for q, nm in enumerate(R['names']): x = z if (nm.startswith('head: missed') or nm in ('head: 100', 'head: 50') or nm.startswith('carry:')) else np.nan_to_num(np.asarray(F[nm], np.float64)); e += R['weights'][q] * (x - R['mean'][q]) / R['sd'][q]
        return e
    return dict(format_version=RULERS_FORMAT_VERSION, note_idx=idx, tail_eta=eta(rel['sliders']['tails']), tick_eta=eta(rel['sliders']['ticks']), ticks=n_check - 1)

# ---- fit v16 (core 1.0.23 in the making): the draft of 2026-12-15. Everything above is core 1.0.22's rulers.py with read_map and read_sliders renamed _read_map_base and
# _read_sliders_base, nothing else changed. A release whose rulers carry 'table16' (fit v16's rulers by name, fit-runner export_core16.py) is read as the one input table
# (read16.py, table_read.py, table_inputs.py); every other release is read exactly as before.
_LAST16 = {}
def read_map(map_result, skills_result, rel, tempo=None, bodies=None):
    out = _read_map(map_result, skills_result, rel, tempo, bodies); out['rate'] = np.full(len(out['note_idx']), float((map_result.get('map') or {}).get('rate') or 1.0))   # core 1.0.23: the windows need the rate of play (game_rules.windows_at)
    return out
def _read_map(map_result, skills_result, rel, tempo=None, bodies=None):
    """bodies: for a fit v16 release, the map's slider bodies (table_inputs.slider_bodies(mapnotes, osu, mods, settings, radius)); the overlap inputs need the map's file, which a reading does not hold"""
    if not rel.get('table16'): return _read_map_base(map_result, skills_result, rel, tempo=tempo)
    if bodies is None: raise ValueError('a fit v16 release reads the slider bodies: pass bodies=table_inputs.slider_bodies(...)')
    import sys, read16; out = read16.read_map16(map_result, skills_result, rel['table16_base'], rel['table16'], bodies, tempo, IN, sys.modules[__name__]); _LAST16.clear(); _LAST16[id(map_result)] = out.pop('table'); return out
def read_sliders(map_result, skills_result, rel, client_stable=False):
    if not rel.get('table16'): return _read_sliders_base(map_result, skills_result, rel, client_stable=client_stable)
    T = _LAST16.get(id(map_result))
    if T is None: raise ValueError('a fit v16 release reads a map\'s sliders after the map itself: call read_map on this map first')
    import sys, read16; return read16.read_sliders16(map_result, skills_result, dict(table=T), rel['table16'], IN, sys.modules[__name__], client_stable=client_stable)
