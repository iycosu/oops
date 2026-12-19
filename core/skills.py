"""core/skills.py - oO!ps scoring core, part 2b: the skill scores of every note of one map under one mod combination (the s23 scorer).

    skill_scores(map_result, params) -> {'format_version', 'fields': [...], 'notes': [one record per circle and slider, named fields]}

map_result is the output of mapnotes.map_notes; params is the release's skill settings ({skill: {setting: value}}). Needs numpy only (table.py stands in for pandas) (the scoring functions
read a map's notes as a table); no files, no paths, nothing about a play or a player. Made by build_skills.py from note-skills-pieces-s23.py: every scoring function copied
unchanged, the body of its per-map loop as _score_version(); checked map for map against the stored scores (test_skills.py).
Not produced: the *_pct_all fields (a note's rank among all notes of one player's maps), which are about a player's library, not about the map."""
import math
import numpy as np, table as pd
SKILLS_FORMAT_VERSION = 1
FIELD_TYPES = {'note_idx': 'int16', 'obj_type': 'int8', 't_real_ms': 'int32', 'jump_r': 'float', 'move_ms': 'float', 'leave_r': 'float', 'leave_ms': 'float', 'gap_prev_ms': 'float', 'angle_prev': 'float', 'speed_ratio': 'float', 'turn_signed': 'float', 'sl_vel_rps': 'float', 'gap_next_ms': 'float', 'gap_ratio': 'float', 'offbeat': 'int8', 'poly_mix': 'int8', 'snap_div': 'int8', 'on_screen': 'int16', 'overlap_prev': 'float', 'overlap_next': 'float', 'vis_ms': 'float', 'radius_px': 'float', 'm_hd': 'int8', 'gone_before_move': 'int8', 'm_fl': 'int8'}   # the number types the measured fields had when the old chain scored them
def memory(x, t_ms, keep, rest_half_s, include_current):
    """The one memory block every skill with a run uses (s12). Two settings:
       keep        = share of the run kept per event (note or move): the run is mostly the last ~1/(1-keep) events
       rest_half_s = extra fade during a rest: seconds for the run to halve; only bites when a gap is longer than a normal
                     event gap (the run fades by whichever forgets more, the per-event keep or the time fade)
    run_k = run_(k-1) x min(keep, 0.5^(gap / rest_half_s)) + x_k x (1 - keep).
    include_current: True = the run at a note includes that note; False = only the events before it.
    Step response: after N events of the same value x, the run is (1 - keep^N) of x (e.g. keep 0.9: 10 events 65%, 20 events 88%)."""
    out = np.zeros(len(x)); R = 0.0
    for k in range(len(x)):
        if k:
            a = 0.5 ** (max(0.0, (t_ms[k] - t_ms[k - 1]) / 1000.0) / rest_half_s)
            before = R * min(1.0, a / keep)
        else: before = 0.0
        R = before * keep + x[k] * (1 - keep)
        out[k] = R if include_current else before
    return out

def jumps(m, P):
    """m: one map version's note rows (circles and sliders), sorted by note_idx; P: the jumps settings (skill-params.json)"""
    e = []; run = []; R = 0.0; prev_t = None; prev_v = None
    L = P['SLIDER_LENIENCY']
    for r in m.itertuples():
        if pd.isna(r.jump_r):            # first note of the map: nothing to move from
            eff = 0.0; v = None
        else:
            d = L * r.leave_r + (1 - L) * r.jump_r
            ms = L * r.leave_ms + (1 - L) * r.move_ms if not pd.isna(r.move_ms) else r.gap_prev_ms
            if pd.isna(ms) or ms <= 0: ms = r.gap_prev_ms   # a note that starts while the previous object is still going
            v = d / max(P['MIN_MOVE_S'], ms / 1000.0)
            ang = 0.0 if pd.isna(r.angle_prev) else r.angle_prev / 180.0
            acc = 0.0 if not prev_v or prev_v < 0.5 or v < 0.5 else min(P['ACC_CAP'], max(0.0, math.log2(v / prev_v)))
            eff = (v ** P['SPEED_POW']) * (1 + P['DIST_W'] * d) * (1 + P['ANGLE_W'] * ang ** P['ANGLE_POW']) * (1 + P['ACC_W'] * acc)
        prev_v = v
        prev_t = r.t_real_ms; e.append(eff)
    e = np.array(e); run = memory(e, m.t_real_ms.values, P['RUN_KEEP'], P['RUN_HALF_S'], True)
    gate, ex = jump_exit(m, P)
    return e, run, e * (1 + P['RUN_W'] * run / P['V_REF']), gate, ex

def jump_exit(m, P):
    """s19 (2026-11-18): the exit. Hitting a note while a fast move comes next costs accuracy (the motion runs into the next
    move). Checked on iyc and the second player: next-move speed raises aim misses, turning back at the note lowers them, landing shifts
    short before a fast reversal, and the effect is gone once the next note is 200-250 ms away. Note metrics only:
      gate = 1 / (1 + exp((gap to the next note - EXIT_GAP_MS) / EXIT_SOFT_MS))    soft, no hard line
      turn = (1 - cos(angle at this note)) / 2                                     0 = straight on, 1 = reverse
      exit = gate x log(1 + next move speed in radii/s) x (1 - EXIT_TURN_W x turn)
    Returns (gate, exit): two of jumps' own numbers, NOT multiplied into the jump score. Most of the effect is the gate itself
    (the next note is due, so you can't settle on this one); the next move's speed and turn add to it. How much each counts
    is the fit's job (model.COMBINE: EXIT_GATE_W, EXIT_W, added on the aim-miss link, not multiplied). Checked 2026-11-18
    on all notes: gate + exit beside jumps, all other skills and carry-over: iyc +1,893, the second player +341 log-likelihood on aim
    misses (exit weight +0.67 / +0.55); the exit multiplied into the jump score instead gave only +43 / +22.
    Every circle and slider with a next note; the gate only needs the time to the next note (a long slider is far from its
    next note, so its gate is ~0 anyway). A missing angle (tiny or stacked move) counts as no turn. No AR in it (exit x AR
    is an open check)."""
    mv = moves(m, P); ang = m.angle_prev.values; gap = m.gap_next_ms.values
    out = np.zeros(len(mv)); gt = np.zeros(len(mv))
    for k in range(len(mv) - 1):
        vn = mv[k + 1][1]
        if pd.isna(gap[k]): continue
        gate = 1.0 / (1.0 + math.exp(min(50.0, (gap[k] - P['EXIT_GAP_MS']) / P['EXIT_SOFT_MS'])))
        gt[k] = gate
        if vn is None: continue
        turn = 0.0 if pd.isna(ang[k + 1]) else (1 - math.cos(math.radians(ang[k + 1]))) / 2   # no angle (tiny or stacked move): no turn
        out[k] = gate * math.log1p(vn) * (1 - P['EXIT_TURN_W'] * turn)
    return gt, out

def moves(m, P):
    """per note: (distance in radii, speed in radii per second) of the move into it, with slider leniency; None for the first note"""
    out = []; L = P['SLIDER_LENIENCY']
    for r in m.itertuples():
        if pd.isna(r.jump_r): out.append((None, None)); continue
        d = L * r.leave_r + (1 - L) * r.jump_r
        ms = L * r.leave_ms + (1 - L) * r.move_ms if not pd.isna(r.move_ms) else r.gap_prev_ms
        if pd.isna(ms) or ms <= 0: ms = r.gap_prev_ms
        out.append((d, d / max(P['MIN_MOVE_S'], ms / 1000.0)))
    return out

def aim_parts(m, P):
    """pieces of the move into each note, as jumps() computes them: speed v (radii per second), distance d (radii), angle share (0-1), the speed-up in doublings
    BEFORE its cap (acc_raw), and for the exit: log(1 + the NEXT move's speed) and the turn at the next note (0 = straight on, 1 = reverse), 0 where jump_exit() has none"""
    n = len(m); v = np.zeros(n); d_ = np.zeros(n); ang = np.zeros(n); accr = np.zeros(n); has = np.zeros(n, bool); prev_v = None; L = P['SLIDER_LENIENCY']
    for i, r in enumerate(m.itertuples()):
        if pd.isna(r.jump_r): vv = None
        else:
            d = L * r.leave_r + (1 - L) * r.jump_r
            ms = L * r.leave_ms + (1 - L) * r.move_ms if not pd.isna(r.move_ms) else r.gap_prev_ms
            if pd.isna(ms) or ms <= 0: ms = r.gap_prev_ms
            vv = d / max(P['MIN_MOVE_S'], ms / 1000.0); v[i] = vv; d_[i] = d; has[i] = True
            ang[i] = 0.0 if pd.isna(r.angle_prev) else r.angle_prev / 180.0
            accr[i] = 0.0 if not prev_v or prev_v < 0.5 or vv < 0.5 else max(0.0, math.log2(vv / prev_v))
        prev_v = vv
    a = m.angle_prev.values.astype(float); gap = m.gap_next_ms.values.astype(float); lvn = np.zeros(n); turn = np.zeros(n)
    for k in range(n - 1):
        if not np.isfinite(gap[k]) or not has[k + 1]: continue
        lvn[k] = math.log1p(v[k + 1]); turn[k] = 0.0 if not np.isfinite(a[k + 1]) else (1 - math.cos(math.radians(a[k + 1]))) / 2
    return v, d_, ang, accr, lvn, turn

def fc_parts(m, P):
    """finger control's four effort pieces before their weights (as finger_control() builds them): syncopation, straight/triplet mix, triplet gap, rhythm change"""
    gr = m.gap_ratio.values.astype(float)
    chg = np.where(np.isfinite(gr) & (gr > 0), np.minimum(2.0, np.abs(np.log2(np.where(gr > 0, gr, 1.0)))), 0.0)
    off = m.offbeat.fillna(0).values.astype(float); mix = m.poly_mix.fillna(0).values.astype(float); trip = m.snap_div.fillna(4).isin([3, 6, 12]).values.astype(float)
    # s23 (build list 11, iyc 2026-11-26): judged against the rhythm played, not the map's stated beat. A passage written only in thirds of the
    # beat (the last PURE_N notes sit on 1/1, 1/3, 1/6 or 1/12 and none on 1/2, 1/4, 1/8, 1/16) is the same passage in halves at 1.5x the tempo:
    # no triplet gap, no straight/triplet mix, and off-beat only for the finer notes (1/6, 1/12, as 1/4 and 1/8 are in straight time).
    sd = m.snap_div.fillna(4).values.astype(int); tri = np.isin(sd, (3, 6, 12)); ok3 = np.isin(sd, (1, 3, 6, 12)); N_ = int(P.get('PURE_N', 8)); pure = np.zeros(len(sd), bool)
    c_ok = np.cumsum(np.r_[0, ok3.astype(int)]); c_tr = np.cumsum(np.r_[0, tri.astype(int)])
    for k in range(len(sd)):
        a_ = max(0, k - N_ + 1); pure[k] = (c_ok[k + 1] - c_ok[a_] == k + 1 - a_) and (c_tr[k + 1] - c_tr[a_] > 0)
    trip = np.where(pure, 0.0, trip); mix = np.where(pure, 0.0, mix); off = np.where(pure, np.isin(sd, (6, 12)).astype(float), off)
    return off * (chg >= 0.1), mix, trip, chg, off * (chg < 0.1)

def rd_parts(m, P, pos):
    """reading's pieces that reading() computes and does not return: surprise against the move two back, slider speed change, rhythm surprise"""
    n = len(m); surp2 = np.zeros(n)
    if pos is not None: surp2 = reading_positions(m, pos)[1]
    sv = m.sl_vel_rps.values.astype(float); ob = m.obj_type.values; last = np.nan; svc = np.zeros(n)
    for i in range(n):
        if ob[i] == 1 and np.isfinite(sv[i]) and sv[i] > 0:
            if np.isfinite(last) and last > 0: svc[i] = min(3.0, abs(np.log2(sv[i] / last)))
            last = sv[i]
    gr = m.gap_prev_ms.values.astype(float); med = pd.Series(gr).shift(1).rolling(3, min_periods=2).median().values
    rs = np.where((gr > 0) & (med > 0), np.minimum(2.0, np.abs(np.log2(np.where(gr > 0, gr, 1.0) / np.where(med > 0, med, 1.0)))), 0.0)
    return surp2, svc, rs

def aim(m, P):
    """s21 (2026-11-19, fit v4 decision 14): aim's three own numbers instead of one multiplied score.
      effort = the move's effort (as jumps() before: speed in radii per second, with the small angle and speed-up factors)
      short  = a short memory of effort (SHORT_KEEP per move, about the last 1-2 moves; includes this move)
      run    = the run (RUN_KEEP per move, about the last 10 moves, RUN_HALF_S rest fade; includes this move)
    They go to the fit as separate inputs (aim-strain.md: held-out +730 vs +637 for effort x (1 + 8 run / 40)).
    Returns (effort, short, run, exit gate, exit). The memories are built from the full effort of every move; the aim /
    spaced-streams split (split_w) is applied afterwards, to the note's own numbers only."""
    e, run, sc, gate, ex = jumps(m, P)
    short = memory(e, m.t_real_ms.values, P['SHORT_KEEP'], P['SHORT_HALF_S'], True)
    return e, short, run, gate, ex

def flow_parts(m, P):
    """Stream-likeness from what the cursor does (2026-12-01; iyc 08:23: "yes lets put it into the fit"). Map only. Returns (fast, flow, raw flow), one value per note.
      fast = how much the note is a fast note, 0-1, soft: the gap before it is a third of a beat or shorter (gap_48, the gap in 48ths of a beat of the map's tempo, at most
             BEAT_48), and the gap is short on the clock too: under QUARTER_MS for a quarter beat or shorter, under THIRD_MS for a third (a quarter beat of 120 ms or
             more is that map's jump rhythm; a third of 130 ms or more is single-tapped). A half beat is never fast.
      raw  = how far players flow through a move like this one without stopping the cursor (speed at the press / top speed on the way): a smooth curve of the distance
             between the circles' edges (the move in radii less 2, from 0 to 4; after a slider the move is measured from where the slider lets go, leave_r), the turn
             (it only counts while the edges are up to 2 radii apart) and the gap (held flat below GAP_LO ms, where the plays have no wide moves). Fitted once on all
             players' plays, each player weighing the same (analyzer/stream-likeness-test/curve.py), then fixed here as a rule of the map: no player's cursor enters a score.
      flow = raw stretched so that the snap level (SNAP) is 0 and the flow level (FLOW) is 1."""
    gp = m.gap_prev_ms.values.astype(float); gb = (m.gap_48.values.astype(float) if 'gap_48' in m else np.full(len(m), np.nan))
    ok = np.isfinite(gp) & (gp > 0) & np.isfinite(gb)
    sb = 1.0 / (1.0 + np.exp(np.clip((gb - P['BEAT_48']) / P['BEAT_SOFT'], -50, 50)))
    sm = 1.0 / (1.0 + np.exp(np.clip((gp - np.where(gb > P['QUARTER_48'], P['THIRD_MS'], P['QUARTER_MS'])) / P['MS_SOFT'], -50, 50)))
    fast = np.where(ok, sb * sm, 0.0)
    mv = m.leave_r.fillna(m.jump_r).fillna(0).values.astype(float); e = np.clip(mv - 2.0, 0.0, 4.0); mid = np.clip(e, 0.0, 2.0)
    t = np.clip(np.nan_to_num(m.angle_prev.values.astype(float), nan=60.0), 0.0, 180.0) / 90.0
    g = (np.clip(np.nan_to_num(gp, nan=100.0), P['GAP_LO'], P['GAP_HI']) - 100.0) / 30.0
    z = P['C0'] + P['C1'] * e + P['C2'] * e * e + P['C3'] * mid * np.minimum(t, 1.5) + P['C4'] * g + P['C5'] * e * g + P['C6'] * mid * g
    raw = 1.0 / (1.0 + np.exp(-z)); flow = np.clip((raw - P['SNAP']) / (P['FLOW'] - P['SNAP']), 0.0, 1.0)
    return fast, flow, raw

def split_w(m, chain, P, FL=None):
    """s21 (fit v4 decision 1, option 2): how stream-like a note's move is, 0-1, soft. It decides how a spaced move is shared
    between aim (1 - w) and spaced streams (w), so no note counts fully on both.
      flow = 1 / (1 + exp((turn angle - ANGLE_DEG) / ANGLE_SOFT))     small turns -> 1, back-and-forth -> 0 (no angle: 0.5)
      run  = 1 / (1 + exp(-(tapping run - RUN_NOTES) / RUN_SOFT))     tapping run = the soft chain count from the gaps
                                                                     (note metric gap_prev_ms), the largest over this note and the next LOOK_AHEAD
      w    = sqrt(flow x run)                                         both needed
    Aim keeps 1 - w x continuity (see main: it only gives up what spaced streams receive); spaced streams take w x continuity.
    All four settings are hand-set assumptions (iyc, 2026-11-19: to be tuned by hand after labelling many maps; no clean
    solution expected). Built from note metrics only (turn angle, gaps)."""
    ang = m.angle_prev.values.astype(float)
    flow = np.where(np.isfinite(ang), 1.0 / (1.0 + np.exp(np.clip((ang - P['ANGLE_DEG']) / P['ANGLE_SOFT'], -50, 50))), 0.5)
    if FL is not None: flow = FL[0] * FL[1]   # 2026-12-01: the turn line is replaced by fast x flow (flow_parts); the run is the new chain's
    n = len(chain); ahead = np.array(chain, float).copy(); k = int(P['LOOK_AHEAD'])
    for j in range(1, k + 1): ahead[:n - j] = np.maximum(ahead[:n - j], np.asarray(chain, float)[j:]) if n > j else ahead[:n - j]
    run = 1.0 / (1.0 + np.exp(np.clip(-(ahead - P['RUN_NOTES']) / P['RUN_SOFT'], -50, 50)))
    return np.sqrt(flow * run)

def aim_control(m, P):
    """s12: aim control's OWN score, independent of the other skills (how it combines with jumps is the fit's job).
    speed change = how much move speed changed vs the previous move (doublings, capped at SPEED_CHG_CAP); leaving a slider,
                   measured against the slider ball's speed (SLIDER_PREV_SPEED)
    run          = sustained speed change over the moves BEFORE this note (memory block: RUN_KEEP per move, RUN_HALF_S rest fade)
    fade         = 1 / (1 + (move size in radii / SIZE_REF) ^ SIZE_POW): only small moves are affected
    ac_score     = run x fade.  In the fit it combines with jumps as jumps x (1 + AC_W x ac_score) (model.COMBINE in the
                   settings), which is what was checked on iyc and the second player on 2026-11-17."""
    mv = moves(m, P); ob = list(m.obj_type); slv = list(m.sl_vel_rps); W = P['SLIDER_PREV_SPEED']
    chg = np.zeros(len(mv)); fade = np.zeros(len(mv))
    for k in range(len(mv)):
        d, v = mv[k]
        if v is not None and k >= 1 and mv[k - 1][1] is not None:
            vp = mv[k - 1][1]; s = P['SPEED_SOFT']
            if ob[k - 1] == 1 and not pd.isna(slv[k - 1]) and math.isfinite(slv[k - 1]):
                vp = math.exp((1 - W) * math.log(vp + s) + W * math.log(slv[k - 1] + s)) - s
            chg[k] = min(P['SPEED_CHG_CAP'], abs(math.log2((v + s) / (vp + s))))
        fade[k] = 0.0 if d is None else 1.0 / (1.0 + (d / P['SIZE_REF']) ** P['SIZE_POW'])
    # s23 (build list 1, iyc 2026-11-26): scored where the speed change happens. The run now includes the change into this note,
    # and a steady move (change under STEADY_CHG) keeps only STEADY_KEEP of the run, so it is not carried through a burst.
    t = m.t_real_ms.values; run = np.zeros(len(chg)); R = 0.0; keep = P['RUN_KEEP']; sk = P.get('STEADY_KEEP', 0.4); sc_ = P.get('STEADY_CHG', 0.15)
    for k in range(len(chg)):
        if k: R = R * min(1.0, (0.5 ** (max(0.0, (t[k] - t[k - 1]) / 1000.0) / P['RUN_HALF_S'])) / keep)
        R = R * (keep if chg[k] >= sc_ else min(keep, sk)) + chg[k] * (1 - keep); run[k] = R
    return run, run * fade, chg

def speed(m, P):
    """s9: rate only. score = (tap rate at the note / R_REF) ^ SPEED_POW; tap rate = presses per second from the tighter of
    the gaps before and after the note (real time, so DT/HT count). Short bursts aren't averaged away.
    "Inside a fast chain" is left to streams (chain length); the two work together on the same notes. (Until s8 speed also
    had a keeping-it-up memory; checked on iyc and the second player it mostly measured the same thing as streams' chain length.)"""
    gp = list(m.gap_prev_ms); gn = list(m.gap_next_ms); e = []
    for k in range(len(gp)):
        gs = [g for g in (gp[k], gn[k]) if not pd.isna(g) and g > 0]
        rate = 1000.0 / max(P['MIN_GAP_MS'], min(gs)) if gs else 0.0
        e.append((rate / P['R_REF']) ** P['SPEED_POW'])
    return np.array(e)

def streams(m, P, FL=None):
    """Unbroken chains tapped while moving. No tap rate in the score (that's speed's), no spacing (that's spaced streams').
    link    = how strongly the gap into this note continues a chain: a soft gate on gap length (CHAIN_MS, CHAIN_POW; no
              hard cut) x evenness with the gap before it (EVEN_K per doubling of change)
    chain   = soft count of chain notes before this one: chain_k = link_k x (chain_{k-1} + 1)
    member  = how much the note belongs to a chain (strongest of the link into it and the link out of it)
    effort  = member x (1 + LEN_W x log2(1 + capped chain) + ANGLE_W x turn share + FLIP_W x turn flip
                       + ENTRY_W x 0.5^(chain / ENTRY_HALF) + EXIT_W x chain end)
    capped chain = chain x LEN_CAP / (chain + LEN_CAP): a soft cap (s19, 2026-11-18), no hard line
    length  = log2(1 + chain): streams' second number (s19), the full chain length, weighted in the fit per result
    The chain count is this skill's run; there is no separate fading memory.
    s19 calibration (2026-11-18, iyc, the second player, the third player): the old score (LEN_W 3, uncapped log2) overrated long streams for misses.
    Burst length matters up to ~8 notes; deeper in a long stream players miss LESS than a capped score predicts (misses gather
    at the start), while their timing spreads more. So the score caps the length (LEN_W 1, soft cap ~8) and the full length
    is its own number: weight on stream misses negative, on timing error positive (model.COMBINE ST_LEN_MISS_W,
    ST_LEN_TIMING_W). On stream misses vs the old score: iyc +1,126, the second player +176, the third player +477 log-likelihood."""
    gp = list(m.gap_prev_ms); ang = list(m.angle_prev); turn = list(m.turn_signed); n = len(gp)
    def gate(g): return 0.0 if pd.isna(g) or g <= 0 else 1.0 / (1.0 + (g / P['CHAIN_MS']) ** P['CHAIN_POW'])
    if FL is None: G = [gate(g) for g in gp]
    else:
        # 2026-12-01 (iyc: fast jumps "dont need to be on streams"; a cut stream stays; "exit jump"): a chain is made of fast notes that flow. A snapped note with flow
        # on both sides is a cut and the chain goes on through it; a run of snapped notes is no chain; a snapped note at the end of a run is the exit and ends it.
        F_, f_ = FL[0], FL[1]; ff = [float(F_[k] * f_[k]) for k in range(n)]
        G = [float(F_[k]) * max(float(f_[k]), min(ff[k - 1] if k else 0.0, ff[k + 1] if k + 1 < n else 0.0)) for k in range(n)]
    link = [0.0] * n
    for k in range(1, n):
        ev = 1.0
        if k >= 2 and not pd.isna(gp[k - 1]) and gp[k - 1] > 0 and not pd.isna(gp[k]) and gp[k] > 0:
            ev = 2.0 ** (-P['EVEN_K'] * abs(math.log2(gp[k] / gp[k - 1])))
        link[k] = G[k] * (ev if G[k - 1] > 0.5 else 1.0)
    e = []; ch = []; parts = []; C = 0.0
    for k in range(n):
        C = link[k] * (C + 1) if k else 0.0
        nxt = link[k + 1] if k + 1 < n else 0.0
        mem = max(link[k], nxt)
        a = 0.0 if pd.isna(ang[k]) else ang[k] / 180.0
        fl = 0.0
        if k and not pd.isna(turn[k]) and not pd.isna(turn[k - 1]) and turn[k] * turn[k - 1] < 0: fl = min(abs(turn[k]), abs(turn[k - 1])) / 180.0
        entry = 0.5 ** (C / P['ENTRY_HALF']); ex = link[k] * (1 - nxt)
        Cc = C * P['LEN_CAP'] / (C + P['LEN_CAP']) if C > 0 else 0.0
        eff = mem * (1 + P['LEN_W'] * math.log2(1 + Cc) + P['ANGLE_W'] * a + P['FLIP_W'] * fl + P['ENTRY_W'] * entry + P['EXIT_W'] * ex)
        e.append(eff); ch.append(C); parts.append((mem, a, fl, entry, ex, link[k], nxt))
    return np.array(e), np.array(ch), np.array(parts)

def spaced_streams(m, P, st_parts, w=None):
    """s12: spaced streams' OWN score: a spaced move made at tapping pace, independent of the other skills.
    spacing    = distance from the previous note in circle widths, the same move as jumps and aim control: measured with slider
                 leniency (SLIDER_LENIENCY share of leave_r, the rest jump_r), halved (s20, 2026-11-18; until s19 it was jump_r / 2)
    continuity = the weaker of the chain link into the note and the link out of it (tapping carries on through the move);
                 chain length plays no part, so a hard 3-4 note spaced burst scores fully.
    ss_score   = spacing ^ SS_POW x continuity.  In the fit it combines as (jumps x speed x streams) x (1 + SS_W x ss_score)
                 (model.COMBINE), which is what was checked on iyc and the second player on 2026-11-17."""
    L = P.get('SLIDER_LENIENCY', 1.0)
    sp = (L * m.leave_r.fillna(m.jump_r).fillna(0).values + (1 - L) * m.jump_r.fillna(0).values) / 2.0
    cont = np.minimum(st_parts[:, 5], st_parts[:, 6])
    # s21 (fit v4 decisions 1 and 5): the combination, not spacing alone: spacing x continuity x tapping pace into the note
    # (gap_prev_ms, a note metric) x the stream-likeness of the move (split_w; aim keeps the other 1 - w)
    gp = m.gap_prev_ms.values.astype(float); rate = np.where(np.isfinite(gp) & (gp > 0), 1000.0 / np.maximum(P['MIN_GAP_MS'], gp), 0.0)
    ss = sp ** P['SS_POW'] * cont * (rate / P['R_REF']) ** P['SS_RATE_POW'] * (1.0 if w is None else w)
    return sp, ss, ss_exit(m, P, ss)

def ss_exit(m, P, ss):
    """s19 (2026-11-18): spaced streams' exit, its own number next to ss_score. A spaced next note due soon raises stream misses
    on this note, and much more so the faster the tapping: checked on iyc and the second player, the next note's ss_score weight on stream
    misses rose from about +0.2 under 170 BPM to +1.9 / +2.7 at 230+ BPM (1/4 notes), roughly with BPM^3.
      gate    = 1 / (1 + exp((gap to the next note - EXIT_GAP_MS) / EXIT_SOFT_MS))
      ss_exit = gate x next note's ss_score x (tap rate to the next note / R_REF) ^ EXIT_RATE_POW
    How much it counts is the fit's job (model.COMBINE: SS_EXIT_W, on log(1 + ss_exit), added on the stream-miss link).
    Size of the effect, beside all skills, jumps' exit and carry-over: iyc +36, the second player +15 log-likelihood on stream misses
    (small but the same direction for both); with the tap rate in it, about twice the gain of the next note's spacing alone."""
    gap = m.gap_next_ms.values.astype(float); out = np.zeros(len(ss))
    for k in range(len(ss) - 1):
        if not np.isfinite(gap[k]) or gap[k] <= 0 or ss[k + 1] <= 0: continue
        gate = 1.0 / (1.0 + math.exp(min(50.0, (gap[k] - P['EXIT_GAP_MS']) / P['EXIT_SOFT_MS'])))
        rate = 1000.0 / max(P['MIN_GAP_MS'], gap[k])
        out[k] = gate * ss[k + 1] * (rate / P['R_REF']) ** P['EXIT_RATE_POW']
    return out

def finger_control(m, P):
    """s13: pressing on rhythm that doesn't sit on the main beat. Its own score, rate-free (speed covers rate).
    effort = SYNC_W x off-beat note the rhythm changes onto (syncopation) + OFF_STEADY_W x off-beat note inside a steady rhythm
             + MIX_W x straight/triplet mix in the last 8 notes + TRIP_W x triplet-type gap
             + CHG_W x rhythm change into the note (|log2 gap ratio|, capped 2)
    fc_score = memory block of effort (KEEP per note, REST_HALF_S), including the note itself: sustained irregular placement.
    Checked 2026-11-17 on iyc and the second player with tap rate and burst position equal: only syncopation cost both players (off-beat
    notes inside a steady rhythm cost iyc only, likely technique);
    triplet/mixed divisions cost iyc only; rhythm changes cost neither. Odd vs even burst length is NOT here: which one is
    hard depends on technique (single-tap: even; alternate: odd), so it is a player-side term in the fit."""
    gr = m.gap_ratio.values.astype(float)
    chg = np.where(np.isfinite(gr) & (gr > 0), np.minimum(2.0, np.abs(np.log2(np.where(gr > 0, gr, 1.0)))), 0.0)
    off = m.offbeat.fillna(0).values.astype(float); mix = m.poly_mix.fillna(0).values.astype(float)
    trip = m.snap_div.fillna(4).isin([3, 6, 12]).values.astype(float)
    # s23 (build list 11, iyc 2026-11-26): judged against the rhythm played, not the map's stated beat. A passage written only in thirds of the
    # beat (the last PURE_N notes sit on 1/1, 1/3, 1/6 or 1/12 and none on 1/2, 1/4, 1/8, 1/16) is the same passage in halves at 1.5x the tempo:
    # no triplet gap, no straight/triplet mix, and off-beat only for the finer notes (1/6, 1/12, as 1/4 and 1/8 are in straight time).
    sd = m.snap_div.fillna(4).values.astype(int); tri = np.isin(sd, (3, 6, 12)); ok3 = np.isin(sd, (1, 3, 6, 12)); N_ = int(P.get('PURE_N', 8)); pure = np.zeros(len(sd), bool)
    c_ok = np.cumsum(np.r_[0, ok3.astype(int)]); c_tr = np.cumsum(np.r_[0, tri.astype(int)])
    for k in range(len(sd)):
        a_ = max(0, k - N_ + 1); pure[k] = (c_ok[k + 1] - c_ok[a_] == k + 1 - a_) and (c_tr[k + 1] - c_tr[a_] > 0)
    trip = np.where(pure, 0.0, trip); mix = np.where(pure, 0.0, mix); off = np.where(pure, np.isin(sd, (6, 12)).astype(float), off)
    sync = off * (chg >= 0.1); steady_off = off * (chg < 0.1)
    eff = P['SYNC_W'] * sync + P['OFF_STEADY_W'] * steady_off + P['MIX_W'] * mix + P['TRIP_W'] * trip + P['CHG_W'] * chg
    return eff, memory(eff, m.t_real_ms.values, P['KEEP'], P['REST_HALF_S'], True)

def slider_tech(m, P, sl):
    """s14: what a slider really asks. Lazer only checks the follow circle at the slider's checkpoints (ticks, repeats and the
    lenient tail), so between checkpoints the path can be cut. For each stretch between consecutive checkpoints:
    the straight-line distance between ball positions beyond SLACK radii (what the follow circle and re-acquiring absorb),
    divided by the time for it. sl_score = the fastest such stretch (radii per second); 0 when every checkpoint is within
    reach of the last, however fast or long the ball's own path is (87% of sliders for both iyc and the second player).
    sl: {note_idx: (seg_d_r, seg_dt_s)} from slider-checkpoints-c1.parquet. Number of checkpoints is exposure (chances to
    break), not difficulty: it belongs to the fit's result link."""
    out = np.zeros(len(m)); nchk = np.zeros(len(m))
    for i, k in enumerate(m.note_idx.values):
        seg = sl.get(int(k))
        if seg is None: continue
        d, dt = seg; nchk[i] = len(d)
        out[i] = max([max(0.0, a - P['SLACK_R']) / max(P['MIN_SEG_S'], b) for a, b in zip(d, dt)] or [0.0])
    return out, nchk

def slider_parts(m, P, sl, slz):
    """fit v14, per slider (0 on circles), map only:
    sl_lazy_r    the least travel the game asks for over the whole slider (radii): being inside the follow circle at each tick, repeat and the tail
    sl_lazy_rps  the fastest the cursor must go for it (radii per second): a checkpoint's travel over the time since the checkpoint before
    sl_lazy_n    how many of its ticks and repeats need travel (the tail not counted)
    sl_tail_r    the travel the tail itself needs
    sl_hold      1 when nothing on the slider needs travel: a hold (a buzz slider, a slow slider) - arrive, keep the key down, leave
    sl_arrive    how fast the cursor comes in to the head (radii per second): the move into it over its time
    sl_after_ms  the time from the slider's end (its true end, not the earlier moment the tail is judged) to the next note's time (ms, real time), capped at AFTER_CAP_MS"""
    n = len(m); z = lambda: np.zeros(n); o = dict(sl_lazy_r=z(), sl_lazy_rps=z(), sl_lazy_n=z(), sl_tail_r=z(), sl_hold=z(), sl_arrive=z(), sl_after_ms=z())
    ob = m.obj_type.values; gp = np.nan_to_num(m.gap_prev_ms.values.astype(float), nan=5000.0); mv = np.nan_to_num(np.where(np.roll(ob, 1) == 1, m.leave_r.values.astype(float), m.jump_r.values.astype(float)))
    lm = np.nan_to_num(np.where(np.roll(ob, 1) == 1, m.leave_ms.values.astype(float), m.move_ms.values.astype(float)), nan=5000.0); gn = np.nan_to_num(m.gap_next_ms.values.astype(float), nan=5000.0)
    for i, k in enumerate(m.note_idx.values):
        lz = slz.get(int(k)); seg = sl.get(int(k))
        if lz is None or seg is None: continue
        lz, dur_s = lz
        dt = [max(P['MIN_SEG_S'], float(b)) for b in seg[1]]
        o['sl_lazy_r'][i] = sum(lz); o['sl_lazy_rps'][i] = max([a / b for a, b in zip(lz, dt)] or [0.0]); o['sl_lazy_n'][i] = sum(1 for a in lz[:-1] if a > 0); o['sl_tail_r'][i] = lz[-1] if lz else 0.0
        o['sl_hold'][i] = float(sum(lz) <= 0); o['sl_arrive'][i] = 0.0 if i == 0 else mv[i] / max(P['MIN_SEG_S'], min(lm[i], gp[i]) / 1000.0)
        o['sl_after_ms'][i] = float(np.clip(gn[i] - 1000.0 * dur_s, 1.0, P['AFTER_CAP_MS']))   # from the slider's true end (the tail is judged up to 36 ms before it)
    return {c: v.round(3) for c, v in o.items()}

def reading_positions(m, pos):
    # s17: with HD a note is only visible until its fade-out ends (40% fade-in + 30% fade-out of the approach), so clutter
    # counts what is actually visible
    """note-by-note reading context from note-positions-p1.parquet (pos: that map version's rows). Returns
    clutter when the note appears, surprise vs the move two back (radii), distractor and order ambiguity (log2 ratios)."""
    p = pos.set_index('note_idx').reindex(m.note_idx.values); x = p.x_px.values; y = p.y_px.values
    ap = p.appear_real_ms.values; en = p.end_real_ms.values; t = p.t_real_ms.values; r = m.radius_px.values; n = len(m)
    if 'm_hd' in m and (m.m_hd.fillna(0).values == 1).all(): en = np.minimum(en, ap + 0.7 * (t - ap))
    fl = 'm_fl' in m and (m.m_fl.fillna(0).values == 1).all()   # s18: with FL only notes inside the light (around the previous note) count as clutter
    if fl: Rl = fl_radius(FL_P, np.arange(n) * 1.5)
    ons_app = np.zeros(n); surp2 = np.zeros(n); distr = np.zeros(n); order = np.zeros(n)
    if np.isnan(x).any(): return ons_app, surp2, distr, order
    for k in range(n):
        j0 = np.searchsorted(t, ap[k] - 20000); j1 = np.searchsorted(ap, ap[k], side='right')
        if fl:
            c = int(np.searchsorted(t, ap[k])) - 1; cx, cy = (x[c], y[c]) if c >= 0 else (256.0, 192.0)
            ons_app[k] = sum(1 for j in range(j0, j1) if j != k and ap[j] <= ap[k] < en[j] and math.hypot(x[j] - cx, y[j] - cy) <= Rl[min(k, n - 1)])
        else: ons_app[k] = sum(1 for j in range(j0, j1) if j != k and ap[j] <= ap[k] < en[j])
        if k >= 3:
            surp2[k] = math.hypot((x[k] - x[k - 1]) - (x[k - 2] - x[k - 3]), (y[k] - y[k - 1]) - (y[k - 2] - y[k - 3])) / r[k]
        if k >= 2:
            ex = 2 * x[k - 1] - x[k - 2]; ey = 2 * y[k - 1] - y[k - 2]; tp = t[k - 1]
            dt_ = math.hypot(x[k] - ex, y[k] - ey) / r[k]
            others = [math.hypot(x[j] - ex, y[j] - ey) / r[k] for j in range(k + 1, min(n, k + 8)) if ap[j] <= tp and math.hypot(x[j] - x[k], y[j] - y[k]) > 2 * r[k]]
            if others: distr[k] = max(0.0, math.log2((1 + dt_) / (1 + min(others))))
            if k + 1 < n and ap[k + 1] <= tp and math.hypot(x[k + 1] - x[k], y[k + 1] - y[k]) > 2 * r[k]:
                dk = math.hypot(x[k] - x[k - 1], y[k] - y[k - 1]); dn = math.hypot(x[k + 1] - x[k - 1], y[k + 1] - y[k - 1])
                order[k] = max(0.0, math.log2((dk + r[k]) / (dn + r[k])))
    return ons_app, surp2, distr, order

def reading(m, P, pos=None):
    """s16: knowing where and when the next notes are in time to act on them. Its own score, multiplicative:
    rd_score = (1 + clutter when the note appears) ^ CLUTTER_POW x (1 + clutter at the hit) ^ CLUTTER_HIT_POW
               x (1 + SURP_W x log2(1 + surprise) x (1 + SURP_CROWD_W x log2(1 + clutter when it appears)))
               x (1 + SURP2_W x log2(1 + surprise vs the move two back)) x 2 ^ (LEAD_W x lead time in s)
               x (visible ms / VIS_REF_MS) ^ VIS_POW x (1 + DISTR_W x distractor) x (1 + ORDER_W x order ambiguity)
               x (1 + OV_W x overlap) x (1 + SV_W x slider speed change) x (1 + RSURP_W x rhythm surprise)
    surprise = distance between this move and the previous move (radii); distractor = another visible note sits nearer to
    where the pattern would put the next note than the real next note does; order = the note after next looks next.
    lead time = how long the note has been visible when the previous note is hit (varies within a map: approach rate note by
    note). Without the positions file (pos None) the position-based parts are 0 and clutter at appearance = clutter at the hit."""
    d = m.jump_r.fillna(0).values; dp = np.r_[0.0, d[:-1]]; turn = np.radians(m.angle_prev.fillna(0).values)
    surp = np.sqrt(np.maximum(0.0, d ** 2 + dp ** 2 - 2 * d * dp * np.cos(turn)))
    ons = m.on_screen.fillna(0).values.astype(float)
    if pos is not None: ons_app, surp2, distr, order = reading_positions(m, pos)
    else: ons_app, surp2, distr, order = ons, np.zeros(len(m)), np.zeros(len(m)), np.zeros(len(m))
    ov = np.clip(np.maximum(m.overlap_prev.fillna(0).values, m.overlap_next.fillna(0).values), 0, 1)
    sv = m.sl_vel_rps.values.astype(float); ob = m.obj_type.values; last = np.nan; svc = np.zeros(len(m))
    for i in range(len(m)):
        if ob[i] == 1 and np.isfinite(sv[i]) and sv[i] > 0:
            if np.isfinite(last) and last > 0: svc[i] = min(3.0, abs(np.log2(sv[i] / last)))
            last = sv[i]
    gr = m.gap_prev_ms.values.astype(float); med = pd.Series(gr).shift(1).rolling(3, min_periods=2).median().values
    rs = np.where((gr > 0) & (med > 0), np.minimum(2.0, np.abs(np.log2(np.where(gr > 0, gr, 1.0) / np.where(med > 0, med, 1.0)))), 0.0)
    vis = np.clip(m.vis_ms.fillna(P['VIS_REF_MS']).values.astype(float), 50, None)
    lead = np.clip((vis - m.gap_prev_ms.fillna(5000).values) / 1000.0, -1.0, 5.0)
    sc = (1 + ons_app) ** P['CLUTTER_POW'] * (1 + ons) ** P['CLUTTER_HIT_POW'] \
         * (1 + P['SURP_W'] * np.log2(1 + surp) * (1 + P['SURP_CROWD_W'] * np.log2(1 + ons_app))) * (1 + P['SURP2_W'] * np.log2(1 + surp2)) \
         * 2.0 ** (P['LEAD_W'] * lead) * (vis / P['VIS_REF_MS']) ** P['VIS_POW'] * (1 + P['DISTR_W'] * distr) * (1 + P['ORDER_W'] * order) \
         * (1 + P['OV_W'] * ov) * (1 + P['SV_W'] * svc) * (1 + P['RSURP_W'] * rs)
    return surp, sc, ons_app, lead, distr, order

def rd_exit(m, P, rd):
    """s19 (2026-11-18): reading's exit, its own number next to rd_score. A hard-to-read next note due soon raises skips and
    misreads on this note; a next note due later doesn't. Checked on iyc and the second player on skips and wrong-note misses without any
    aim-miss kind (so it isn't jumps' exit): weight +0.86 / +0.41 beside all skills, jumps' exit and carry-over, unchanged
    with order ambiguity and distractors beside it, and not explained by what appears on screen around the hit (iyc's
    question, 2026-11-18). No tap rate in it: the effect didn't grow with BPM (unlike spaced streams).
      gate    = 1 / (1 + exp((gap to the next note - EXIT_GAP_MS) / EXIT_SOFT_MS))
      rd_exit = gate x next note's rd_score
    How much it counts is the fit's job (model.COMBINE: RD_EXIT_W, on log(1 + rd_exit), added on the reading-miss link)."""
    gap = m.gap_next_ms.values.astype(float); out = np.zeros(len(rd))
    for k in range(len(rd) - 1):
        if not np.isfinite(gap[k]) or not np.isfinite(rd[k + 1]): continue
        out[k] = rd[k + 1] / (1.0 + math.exp(min(50.0, (gap[k] - P['EXIT_GAP_MS']) / P['EXIT_SOFT_MS'])))
    return out

def consistency(m, P):
    """s19 (2026-11-18): a placeholder skill for staying consistent through a map. For now its only number is time into the map:
    seconds since the map's first note (real time). On 2026-11-18 aim misses rose later in maps beyond every other score for
    both players (iyc +483, the second player +187 log-likelihood), while a slow memory of each skill's demand did not explain it. It's the
    same for every player at a given note. Its weight in the fit is 0 for now (model.COMBINE: CON_W), iyc's decision, so it
    doesn't change any grade until that is decided."""
    t = m.t_real_ms.values.astype(float)
    return (t - t[0]) / 1000.0 if len(t) else t

def hd(m, P, pos=None):
    """s17: hitting notes you can no longer see. Map side only: whether HD costs or helps a given player is technique, decided
    on the player side of the fit (like single-tap vs alternate). 0 without HD.
    queue = notes still to hit that have already faded out when you start moving towards this note (from the positions file)
    gone  = this note had faded out before you started moving towards it (gone_before_move)
    hd_score = HD x (1 + QUEUE_W x log2(1 + queue) + GONE_W x gone)
    Checked 2026-11-17 within HD plays (iyc 167, the second player 99): both pieces harder for both players, small on misses (+8 to +19),
    clearer on iyc's 100s/50s (+115 / +132)."""
    on = (m.m_hd.fillna(0).values == 1).astype(float); n = len(m); q = np.zeros(n)
    if pos is not None and on.any():
        p = pos.set_index('note_idx').reindex(m.note_idx.values); ap = p.appear_real_ms.values; t = p.t_real_ms.values
        if not np.isnan(ap).any():
            fade_end = ap + 0.7 * (t - ap)
            for i in range(1, n):
                tp = t[i - 1]; j1 = np.searchsorted(ap, tp, side='right')
                q[i] = sum(1 for j in range(i, j1) if fade_end[j] <= tp < t[j])
    gone = m.gone_before_move.fillna(0).values.astype(float)
    return q, on * (1 + P['QUEUE_W'] * np.log2(1 + q) + P['GONE_W'] * gone)

def fl_radius(P, combo):
    """lazer OsuModFlashlight (read from your lazer's code): size 125, x0.8125 from 100 combo, x0.625 from 200 combo"""
    sc = np.where(combo >= 200, 0.625, np.where(combo >= 100, 0.8125, 1.0))
    return P['FL_SIZE'] * P['FL_SIZE_UNIT'] * sc

def fl_combo(m, sl):
    """combo reached at each note if every judgement so far was hit: +1 per circle, sliders +1 for the head and +1 per
    checkpoint (ticks, repeats, tail). The fit uses the play's real combo instead (it can drop after a miss)."""
    c = []; run = 0
    for k, ob in zip(m.note_idx.values, m.obj_type.values):
        c.append(run); run += 1 + (len(sl[int(k)][0]) if ob == 1 and int(k) in sl else 0)
    return np.array(c, dtype=float)

def flashlight(m, P, pos=None, sl=None):
    """s18: seeing only a circle of light around the cursor. Map side only; whether FL costs a player more or less is the
    player side of the fit. 0 without FL. The cursor is taken to be at the previous note when you start moving.
    out_r  = how far the note is beyond the light when you start moving towards it (circle radii)
    lit_ms = how long the note is lit before you hit it: if it's inside the light when you start moving, from then (or from
             when it appears); otherwise only the last part of the move, once the cursor is within the light's radius;
             minus the light's follow delay (FL_FOLLOW_MS)
    fl_score = FL x (1 + OUT_W x log2(1 + out_r) + LIT_W x max(0, log2(LIT_REF_MS / lit_ms)))
    The light size uses the full-combo combo at each note (the smallest light the map can give); the fit swaps in the
    play's real combo. NOT checked against results yet: no FL plays for iyc, one for the second player."""
    on = (m.m_fl.fillna(0).values == 1).astype(float); n = len(m)
    out_r = np.zeros(n); lit = np.full(n, 5000.0); combo = fl_combo(m, sl or {}); R = fl_radius(P, combo)
    if pos is not None and on.any():
        p = pos.set_index('note_idx').reindex(m.note_idx.values); x = p.x_px.values; y = p.y_px.values; ap = p.appear_real_ms.values; t = p.t_real_ms.values
        r = m.radius_px.values
        if not np.isnan(x).any():
            for k in range(1, n):
                D = math.hypot(x[k] - x[k - 1], y[k] - y[k - 1]); mv = max(1.0, t[k] - t[k - 1])
                out_r[k] = max(0.0, D - R[k]) / r[k]
                if D <= R[k]: lit[k] = t[k] - max(ap[k], t[k - 1])
                else: lit[k] = mv * R[k] / D
                lit[k] = max(25.0, lit[k] - P['FL_FOLLOW_MS'])
    sc = on * (1 + P['OUT_W'] * np.log2(1 + out_r) + P['LIT_W'] * np.maximum(0.0, np.log2(P['LIT_REF_MS'] / lit)))
    return out_r, lit, combo, sc

def _score_version(m, P, SLDk, POSk, SLZk=None):
    global FL_P; FL_P = P['flashlight']
    FLW = flow_parts(m, P['flow']) if 'flow' in P else None   # a release without a 'flow' block (fit v13 and before) is scored the old way, number for number
    e4, ch4, p4 = streams(m, P['streams'], FLW)
    w0 = split_w(m, ch4, P['split'], FLW); e, sh, run, gt, ex = aim(m, P['aim'])
    # s21 fix (iyc, 2026-11-19): aim only gives up what spaced streams receive: the stream-likeness x the tapping continuity through the
    # note (the weaker of the links into and out of it, the same continuity the spaced-stream score uses). Without it a plain jump with a
    # small turn lost ~10% of its aim effort, and a jump onto the first note of a stream nearly all of it, to neither board.
    # s23 (build list 2, iyc 2026-11-26): the last note of a burst takes its continuity from the note before (link in x the link into the note before),
    # so the hand-off to spaced streams covers the whole burst; the first note of a burst is unchanged.
    cont = np.minimum(p4[:, 5], p4[:, 6]); inh = np.r_[0.0, np.minimum(p4[1:, 5], p4[:-1, 5])]; cont = np.maximum(cont, inh)
    w = w0 * cont; sc = e * (1 - w) * (1 + P['aim']['RUN_W'] * run / P['aim']['V_REF'])
    d = m[['beatmap_id', 'mods', 'mod_settings', 'map_hash', 'note_idx']].copy()
    if FLW is not None: d['fast'] = FLW[0].round(3); d['flow'] = FLW[1].round(3)
    d['split_w'] = w0.round(3); d['split_share'] = w.round(3); d['aim_effort_full'] = e.round(2)   # split_share = the share of the move's aim effort that goes to spaced streams
    d['aim_effort'] = (e * (1 - w)).round(2); d['aim_short'] = (sh * (1 - w)).round(2); d['aim_run'] = (run * (1 - w)).round(2)
    # s21 (check 1, 2026-11-19): the fit predicts from the sorted numbers AND the totals; what aim gives up goes to spaced streams as its own numbers
    d['aim_run_full'] = run.round(2); d['ss_effort'] = (e * w).round(2); d['ss_short'] = (sh * w).round(2); d['ss_run'] = (run * w).round(2)
    d['aim_exit_gate'] = gt.round(3); d['aim_exit'] = ex.round(3); d['aim_score'] = sc.round(2)   # aim_score: only to pick the board's own notes and for reports; the fit uses the three numbers
    d['aim_pct_map'] = pd.Series(sc).rank(pct=True).values.round(3)
    run2, ac2, chg2 = aim_control(m, P['aim_control'])
    d['ac_speed_chg'] = chg2.round(3); d['ac_run'] = run2.round(3); d['ac_score'] = ac2.round(3)
    d['ac_pct_map'] = pd.Series(ac2).rank(pct=True).values.round(3)
    sc3 = speed(m, P['speed'])
    d['sp_score'] = sc3.round(3)
    d['sp_rate_bpm'] = (sc3 ** (1 / P['speed']['SPEED_POW']) * P['speed']['R_REF'] * 15).round(1)
    d['sp_pct_map'] = pd.Series(sc3).rank(pct=True).values.round(3)
    d['st_score'] = e4.round(3); d['st_chain'] = ch4.round(2); d['st_member'] = p4[:, 0].round(3)
    d['st_length'] = np.log2(1 + ch4).round(3)
    d['st_pct_map'] = pd.Series(e4).rank(pct=True).values.round(3)
    sp5, ss5, sx5 = spaced_streams(m, P['spaced_streams'], p4, w0)
    d['ss_spacing'] = sp5.round(3); d['ss_score'] = ss5.round(3); d['ss_exit'] = sx5.round(3)
    d['ss_chain'] = (sp5 ** P['spaced_streams']['SS_POW'] * np.minimum(p4[:, 5], p4[:, 6])).round(3)   # spacing x tapping continuity, whatever the turn angle (s20's spaced-stream score)
    d['ss_pct_map'] = pd.Series(ss5).rank(pct=True).values.round(3)
    e6, fc6 = finger_control(m, P['finger_control'])
    d['fc_effort'] = e6.round(3); d['fc_score'] = fc6.round(3); d['fc_pct_map'] = pd.Series(fc6).rank(pct=True).values.round(3)
    s7, n7 = slider_tech(m, P['slider_tech'], (SLDk or {}))
    d['sl_score'] = s7.round(3); d['sl_checkpoints'] = n7.astype(int); d['sl_pct_map'] = pd.Series(s7).rank(pct=True).values.round(3)
    if 'slider' in P and SLZk is not None:   # fit v14 (iyc 2026-12-01): what the cursor must do on a slider, and what kind of slider it is. Only when the release asks.
        for c_, x_ in slider_parts(m, P['slider'], SLDk or {}, SLZk).items(): d[c_] = x_
    su8, rd8, oa8, ld8, ds8, or8 = reading(m, P['reading'], POSk)
    d['rd_surprise'] = su8.round(2); d['rd_clutter_appear'] = oa8.astype(int); d['rd_lead_s'] = ld8.round(3); d['rd_distractor'] = ds8.round(3); d['rd_order'] = or8.round(3)
    d['rd_score'] = rd8.round(3); d['rd_exit'] = rd_exit(m, P['reading'], rd8).round(3); d['rd_pct_map'] = pd.Series(rd8).rank(pct=True).values.round(3)
    o10, l10, c10, fl10 = flashlight(m, P['flashlight'], POSk, SLDk)
    d['fl_out_r'] = o10.round(2); d['fl_lit_ms'] = l10.round(0); d['fl_score'] = fl10.round(3)
    d['con_time_s'] = consistency(m, P.get('consistency', {})).round(2)
    q9, hd9 = hd(m, P['hd'], POSk)
    d['hd_queue'] = q9.astype(int); d['hd_score'] = hd9.round(3)
    # ---- pieces (new columns; nothing above is changed) ----
    pv, pd_, pang, paccr, plvn, pturn = aim_parts(m, P['aim'])
    d['p_aim_v'] = pv.round(3); d['p_aim_d'] = pd_.round(3); d['p_aim_ang'] = pang.round(4); d['p_aim_accraw'] = paccr.round(4); d['p_exit_lvn'] = plvn.round(4); d['p_exit_turn'] = pturn.round(4)
    d['p_st_in'] = p4[:, 5].round(4); d['p_st_out'] = p4[:, 6].round(4); d['p_st_ang'] = p4[:, 1].round(4); d['p_st_flip'] = p4[:, 2].round(4); d['p_st_entry'] = p4[:, 3].round(4); d['p_st_end'] = p4[:, 4].round(4)
    fsy, fmx, ftr, fch, fso = fc_parts(m, P['finger_control']); T_ = m.t_real_ms.values; KP = P['finger_control']['KEEP']; RH = P['finger_control']['REST_HALF_S']
    for nm_, x_ in (('sync', fsy), ('mix', fmx), ('trip', ftr), ('chg', fch), ('steady', fso)):
        d['p_fc_' + nm_] = x_.round(4); d['p_fcm_' + nm_] = memory(x_, T_, KP, RH, True).round(4)
    s2_, svc_, rs_ = rd_parts(m, P['reading'], POSk); d['p_rd_surp2'] = s2_.round(3); d['p_rd_svc'] = svc_.round(3); d['p_rd_rsurp'] = rs_.round(3)
    d['p_ac_chgraw'] = np.nan   # filled below
    mv_ = moves(m, P['aim_control']); ob_ = list(m.obj_type); slv_ = list(m.sl_vel_rps); cr_ = np.zeros(len(mv_)); W_ = P['aim_control']['SLIDER_PREV_SPEED']; s_ = P['aim_control']['SPEED_SOFT']
    for kk in range(1, len(mv_)):
        if mv_[kk][1] is not None and mv_[kk - 1][1] is not None:
            vp_ = mv_[kk - 1][1]
            if ob_[kk - 1] == 1 and not pd.isna(slv_[kk - 1]) and math.isfinite(slv_[kk - 1]): vp_ = math.exp((1 - W_) * math.log(vp_ + s_) + W_ * math.log(slv_[kk - 1] + s_)) - s_
            cr_[kk] = abs(math.log2((mv_[kk][1] + s_) / (vp_ + s_)))
    d['p_ac_chgraw'] = cr_.round(4)

    return d

# ---- the front (written 2026-11-29 for the oO!ps core) ----
def _col(vals, typ):
    if typ in ('float', 'double'): return np.array([np.nan if v is None else v for v in vals], dtype=np.float32 if typ == 'float' else np.float64)
    if any(v is None for v in vals): return np.array([np.nan if v is None else v for v in vals], dtype=np.float64)
    return np.array(vals, dtype={'int8': np.int8, 'int16': np.int16, 'int32': np.int32, 'int64': np.int64}[typ])
def skill_scores(map_result, params):
    """The skill scores of one map's notes. In: mapnotes.map_notes(...)'s output and the skill settings. Out: one record per circle and slider with every score and piece."""
    rows = [r for r in map_result['notes'] if r['obj_type'] < 2]
    if not rows: return dict(format_version=SKILLS_FORMAT_VERSION, fields=[], notes=[])
    m = pd.DataFrame({c: _col([r.get(c) for r in rows], t) for c, t in FIELD_TYPES.items()})
    for c in ('beatmap_id', 'mods', 'mod_settings', 'map_hash'): m[c] = 0
    if 'gap_48' not in m: m['gap_48'] = np.array([np.nan if r.get('gap_48') is None else r.get('gap_48') for r in rows], dtype=np.float64)   # for flow_parts (2026-12-01)
    sl = {int(r['note_idx']): ([np.float32(v) for v in r['seg_d_r']], [np.float32(v) for v in r['seg_dt_s']]) for r in map_result['notes'] if r.get('seg_d_r') is not None}
    pos = pd.DataFrame(dict(note_idx=np.array([r['note_idx'] for r in rows], np.int32), x_px=np.array([r['x_px'] for r in rows], np.float32), y_px=np.array([r['y_px'] for r in rows], np.float32), t_real_ms=np.array([r['t_exact_real_ms'] for r in rows], np.float64), appear_real_ms=np.array([r['appear_real_ms'] for r in rows], np.float64), end_real_ms=np.array([r['end_real_ms'] for r in rows], np.float64)))
    slz = {int(r['note_idx']): ([float(v) for v in r['lz_d_r']], float(r['dur_s'])) for r in map_result['notes'] if r.get('lz_d_r') is not None}
    d = _score_version(m, params, sl or None, pos, slz).drop(columns=['beatmap_id', 'mods', 'mod_settings', 'map_hash']); fields = list(d.columns)
    return dict(format_version=SKILLS_FORMAT_VERSION, fields=fields, notes=[{c: (None if isinstance(v, float) and v != v else (v.item() if hasattr(v, 'item') else v)) for c, v in zip(fields, tup)} for tup in d.itertuples(index=False, name=None)])
def load_skill_params(obj):
    """the skill settings from the release's JSON ({'skills': {skill: {setting: {'value': v}}}}) as {skill: {setting: value}}"""
    return {s: {k: v['value'] for k, v in d.items()} for s, d in obj['skills'].items()}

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
skill_scores = _one_at_a_time(skill_scores)
