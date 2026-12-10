"""stats.py - the skill stats of the app's skill pages (asked by iyc through the app session, 2026-11-29; core 1.0.7).
play_stats: one small block per complete play, made of counts and sums only, so blocks can be added together over any set of plays.
skill_stats: adds the blocks of each group of plays together and turns them into the numbers of each graph. Every definition lives here; the app only draws.
A record R = [notes, misses, accuracy points (300 = 1, 100 = 1/3, 50 = 1/6), timed hits, sum of timing error ms, sum of its square, misses of the board's own kinds]."""
import math, bisect
V = 11; V_ACCEPTED = (9, 10, 11); ACC = {300: 1.0, 100: 1.0 / 3, 50: 1.0 / 6, 0: 0.0}; LEN_CLASS = (5, 9, 21, 61); LEN_BINS = (3, 4, 5, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128)
DEFAULTS = dict(run_min=3, run_gap_tol=0.15, run_gap_max_ms=115.0, run_gap_max_beats=0.345, spaced_radii=1.5, land=1.0 / 3, zone_factor=1.1, zone_floor_radii=1.5, funky_grid_tol=0.12, funky_gap_max_ms=600.0, overlap_min=0.2, comfort=0.85, spacing_classes=(0, 1, 2, 3, 4), spacing_rule='all_smaller_pass', spacing_from_radii=0.5, comfort_need=dict(bursts=100, streams=200, spaced=100, spacing=100), comfort_reach=dict(bpm=15, spacing=0.5), burst_classes=(1,), stream_classes=(2, 3, 4),
                jump_gap_min_ms=60.0, jump_gap_max_ms=260.0, jump_gap_tol=0.2, limit_step_bpm=10, limit_from_bpm=140, limit_min_notes=150, limit_min_steps=4, limit_timing_drop=0.10, limit_miss_factor=2.0, alternating_share=0.8, timing_jump_radii=4.0,
                ar_comfort=dict(steps=(6.0, 7.0, 8.0, 8.4, 8.8, 9.0, 9.2, 9.4, 9.6, 9.8, 10.0, 10.3, 10.7), levels=tuple(-3.0 + 0.5 * i for i in range(15)), miss_bar=1.25, timing_bar=1.05, min_expected_misses=10.0, min_hits=2000, beyond_chance=2.0))   # the last two lines: the single-tapped jumps and the limit numbers (core 1.0.13, iyc 2026-11-30)
def _add(d, k, r):
    o = d.get(k)
    if o is None: d[k] = list(r)
    else:
        for i, x in enumerate(r): o[i] += x
def _rec(x, own=0.0, w=1.0):
    j = x['judgement']; e = x.get('hit_err_ms'); t = j != 0 and e is not None; return [w, w * (j == 0), w * ACC.get(j, 0.0), w * t, w * e if t else 0.0, w * e * e if t else 0.0, w * own]
def _runs(N, S):
    """a run = notes one after another whose gaps stay within 15% of the gap before (a burst ends when the rhythm inside it changes, iyc) and at most 115 ms (130 BPM and up in quarter notes), and a third of a beat or shorter by the map's own tempo (quarter notes, triplets and finer: half-beat jumps on fast maps are not streams).
    Returns per note the length of its run (0 = not in a run of 3 or more) and the run's BPM (15000 / its median gap)."""
    n = len(N); ln = [0] * n; bpm = [0.0] * n; first = [False] * n; i = 0; mb = S.get('run_gap_max_beats'); g = [(r.get('gap_prev_ms') or 1e9) if (mb is None or (r.get('gap_beats') is not None and r['gap_beats'] <= mb)) else 1e9 for r in N]   # a gap longer than a third of a beat is not a stream's (iyc 2026-11-30: the tempo rule); such a gap ends the run
    while i < n:
        j = i + 1
        while j < n and g[j] <= S['run_gap_max_ms'] and (j == i + 1 or abs(g[j] / g[j - 1] - 1) <= S['run_gap_tol']): j += 1
        if j - i >= S['run_min']:
            gs = sorted(g[i + 1:j]); b = 15000.0 / gs[len(gs) // 2]
            for k in range(i, j): ln[k] = j - i; bpm[k] = b
            first[i] = True
        i = j if j > i + 1 else i + 1
    return ln, bpm, first
def play_stats(N, J, kind, order, header, mapf, S=DEFAULTS, comfort=None):
    """N: the map entry's notes (records, in order); J: the judged notes by note_idx; kind: per note the five miss-kind shares; order: their names. Only notes the play reached."""
    K = {k: q for q, k in enumerate(order)}; ln, bpm, first = _runs(N, S); out = dict(v=V, plays=1, aim=dict(off=[0, 0], along=[0, 0], near=[0, 0, 0], on_circle=[0, 0]), aim_control=dict(by_change={}, by_angle={}, cursor=[0] * 10), runs={}, runs_key={}, jumps={}, by_len={}, peak_bpm=0.0, spaced=dict(runs={}, by_spacing={}, miss_zone={}, hit_landing={}, hit_grid={}), finger=dict(funky=[0] * 7, plain=[0] * 7), reading=dict(by_clutter={}, by_hard={}, by_ar={}, by_overlap={}, hd={}, wrong_note=0, notes=0), slider=dict(heads=[0] * 7, circles=[0] * 7, sliders=0, tails_dropped=0, ticks=0, ticks_missed=0))
    rk = [0] * len(N); j = 0   # per note of an alternating run, the key whose note it is (core 1.0.14, iyc 2026-11-30 18:30: the two keys inside streams are shown): a hit's own key; a missed note gets the key whose turn it was
    while j < len(N):
        if not ln[j]: j += 1; continue
        L = ln[j]; ks = [(J.get(N[q]['note_idx']) or {}).get('key') for q in range(j, j + L)]; pr = [(a, b) for a, b in zip(ks, ks[1:]) if a in (1, 2) and b in (1, 2)]
        if len(pr) >= max(2, (L - 1) // 2) and sum(a != b for a, b in pr) >= S['alternating_share'] * len(pr):
            prev = 0
            for q, k in enumerate(ks): prev = k if k in (1, 2) else (3 - prev if prev else 0); rk[j + q] = prev
        j += L
    TM = out.setdefault('timing', {})   # timing by note type (core 1.0.17, the app's round 10): every reached note is one of slider_heads, streams, jumps, other
    A = out['aim']; hd = '1' if 'HD' in (header.get('key_mods') or '') else '0'; ar = '%.1f' % float(mapf.get('ar_eff') or 0); pg = None; hits = []
    for j, r in enumerate(N):
        x = J.get(r['note_idx'])
        if x is None or not x.get('reached') or x.get('judgement') is None: pg = r.get('gap_prev_ms'); continue
        miss = x['judgement'] == 0; ks = [float(kind[j][q]) if miss else 0.0 for q in range(len(order))]; ka = ks[K['aim']]; kt = ks[K['tap']] + ks[K['stream']]; ksa = ks[K['ssaim']]; kr = ks[K['read']]; jr = r.get('jump_r') or 0.0; w = r.get('claim_miss_aim') or 0.0
        if not miss and x.get('off_dist') is not None:
            A['off'][0] += w; A['off'][1] += w * x['off_dist']
            if jr >= 1.0 and x.get('off_along') is not None: A['along'][0] += w; A['along'][1] += w * x['off_along'] / jr
        if x.get('on_circle_ms') is not None: A['on_circle'][0] += w; A['on_circle'][1] += w * x['on_circle_ms']
        wc = r.get('claim_miss_aim_control') or 0.0
        if wc and x.get('cur_top'):
            C = out['aim_control']['cursor']
            for q, val in enumerate((1.0, x['cur_top'], x.get('cur_press') or 0.0, (x.get('cur_press') or 0.0) / x['cur_top'], x.get('cur_brake') or 0.0, x.get('cur_jerk') or 0.0, x.get('cur_top_px') or 0.0, x.get('cur_press_px') or 0.0, x.get('cur_brake_px') or 0.0, x.get('cur_jerk_px') or 0.0)): C[q] += wc * val   # the last four: the same in osu! pixels, added up per play because a number in radii cannot be turned into pixels once maps of different circle sizes are averaged
        A['near'][0] += 1; A['near'][1] += ka; A['near'][2] += ka * (x.get('miss_type') in ('n', 'N'))
        sr = r.get('speed_ratio')
        if sr and sr > 0 and jr >= 0.5: _add(out['aim_control']['by_change'], '%.1f' % max(-3.0, min(3.0, round(math.log2(sr) * 2) / 2)), _rec(x, ka))
        if r.get('angle_prev') is not None and jr >= 1.0: _add(out['aim_control']['by_angle'], str(int(min(165, r['angle_prev'] // 15 * 15))), [1, ka])
        if ln[j]:
            c = sum(ln[j] >= t for t in LEN_CLASS); b = int(round(bpm[j])); R = _rec(x, kt); _add(out['runs'], '%d|%d' % (c, b), R); rk[j] and _add(out['runs_key'], '%d|%d|%d' % (rk[j], c, b), R); _add(out['by_len'], str(max(t for t in LEN_BINS if t <= ln[j])), R); sp = jr; R2 = _rec(x, ksa)
        if ln[j] and not first[j]:   # a run's first note is reached by the move into the stream, which is not stream spacing: it stays out of the spacing and landing numbers
            _add(out['spaced']['by_spacing'], '%.1f|%d' % (round(sp * 10) / 10, c), R2)   # spacing | run length class
            if sp >= S['spaced_radii']: _add(out['spaced']['runs'], '%d|%d' % (c, b), R2)
            Z = out['spaced']['miss_zone']; Hl = out['spaced']['hit_landing']; al = x.get('off_along'); sd = x.get('off_side')
            if miss:   # iyc's diagram (2026-11-30): a circle round the missed note, as wide as the stream's spacing asks, cut in four by the diagonals
                pa = x.get('press_along'); ps = x.get('press_side'); zr = max(S['zone_factor'] * jr, S['zone_floor_radii'])
                lab = 'no_press' if pa is None or ps is None else 'outside' if math.hypot(pa, ps) > zr else 'side' if abs(ps) > abs(pa) else 'ahead' if pa > 0 else 'behind'
                Z[lab] = Z.get(lab, 0) + 1; Z['misses'] = Z.get('misses', 0) + 1
            elif al is not None and sd is not None:
                lab = 'centre' if math.hypot(al, sd) <= S['land'] else 'side' if abs(sd) > abs(al) else 'ahead' if al > 0 else 'behind'
                Hl[lab] = Hl.get(lab, 0) + 1; Hl['hits'] = Hl.get('hits', 0) + 1; gk = '%.2f|%.2f' % (max(-1.0, min(1.0, round(al * 4) / 4)), max(-1.0, min(1.0, round(sd * 4) / 4))); G = out['spaced']['hit_grid']; G[gk] = G.get(gk, 0) + 1
        g = r.get('gap_prev_ms')
        if g and pg and g <= S['funky_gap_max_ms'] and pg <= S['funky_gap_max_ms']:
            gb = r.get('gap_beats')   # funky (iyc 2026-11-30, option 2): the gap is not a whole number of quarter beats of the map's tempo: triplets, sixths and the like
            if gb is not None: _add(out['finger'], 'funky' if abs(gb * 4 - round(gb * 4)) > S['funky_grid_tol'] else 'plain', _rec(x, kt))
        pg = g; Rd = out['reading']; Rd['notes'] += 1; Rd['wrong_note'] += int(bool(miss and x.get('wrong_note'))); rr = [1, int(miss), kr]; _add(Rd['by_clutter'], str(int(min(12, r.get('rd_clutter_appear') or 0))), rr); _add(Rd['by_hard'], '%.1f' % (math.floor((r['hard_read'] if 'hard_read' in r else r['hard_any']) * 2) / 2), rr); _add(Rd['by_ar'], ar, rr); _add(Rd['hd'], hd, rr); _add(Rd['by_overlap'], 'stacked' if (r.get('stack_depth') or 0) > 0 else 'overlapped' if (r.get('overlap_prev') or 0) > S['overlap_min'] else 'clear', rr)
        Sl = out['slider']
        if r.get('obj_type') == 1: _add(Sl, 'heads', _rec(x)); Sl['sliders'] += 1; Sl['tails_dropped'] += int(bool(x.get('tail_dropped'))); Sl['ticks'] += int(x.get('ticks') or 0); Sl['ticks_missed'] += int(x.get('ticks_missed') or 0)
        else: _add(Sl, 'circles', _rec(x))
        _add(TM, 'slider_heads' if r.get('obj_type') == 1 else 'streams' if ln[j] else 'jumps' if jr >= S['timing_jump_radii'] else 'other', _rec(x))   # a slider head is a slider head even inside a stream; a stream note is in a run by the tempo rule; a jump is any other note at least two circle widths from the note before
        hits.append(None if miss or x.get('hit_err_ms') is None else r['t_real_ms'] + x['hit_err_ms'])
    for j in range(1, len(N)):   # jumps outside runs, in a steady rhythm, both notes hit: by the jump's BPM (30000 / gap) and whether the key was the same as on the note before (s1, s2) or the other one (a). Hits only (a miss has no key). Core 1.0.13
        if ln[j]: continue
        g = N[j].get('gap_prev_ms'); gp = N[j - 1].get('gap_prev_ms')
        if not g or not gp or g < S['jump_gap_min_ms'] or g > S['jump_gap_max_ms'] or abs(g / gp - 1) > S['jump_gap_tol']: continue
        x = J.get(N[j]['note_idx']); p = J.get(N[j - 1]['note_idx'])
        if x is None or p is None or not x.get('reached') or not p.get('reached') or x.get('judgement') in (None, 0) or p.get('judgement') in (None, 0): continue
        k = x.get('key'); kp = p.get('key')
        if k in (1, 2) and kp in (1, 2): _add(out['jumps'], '%s|%d' % ('s%d' % k if k == kp else 'a', int(30000.0 / g // 10) * 10), _rec(x))
    for i in range(len(hits) - 4):   # the fastest five hits in a row, by the times the keys went down
        hh = hits[i:i + 5]
        if None not in hh and hh[4] > hh[0]: out['peak_bpm'] = max(out['peak_bpm'], 60000.0 / (hh[4] - hh[0]))
    ao = (mapf or {}).get('ar_own'); AC = S.get('ar_comfort')
    if comfort and ao and AC:   # the own comfort curve (core 1.0.19): per play one record of counts and sums under the approach rate as played and Hidden on or off. What is expected of every reached note at each of a few levels, with what approach rate itself adds taken out of the reading; the level is chosen later, over all the plays looked at
        LV = AC['levels']; nl = len(LV); ex = [0.0] * nl; tq = [0.0] * nl; nn = 0; mm = 0; th = []; LP = comfort.get('limit_positions') or {}; so = comfort.get('soft') or 0.75; A0 = comfort['intercept']; KA = comfort['kappa']
        for r in N:
            x = J.get(r['note_idx'])
            if x is None or not x.get('reached', True): continue
            nn += 1; miss = x['judgement'] == 0; mm += int(miss); hk = [r['hard_' + kk] - ao.get(kk, 0.0) for kk in comfort['kinds']]
            for q, v in enumerate(LV):
                p = 1.0
                for h_ in hk: p *= 1.0 - 1.0 / (1.0 + math.exp(-max(-30.0, min(30.0, h_ - v))))
                ex[q] += 1.0 - p
            e = x.get('hit_err_ms')
            if not miss and e is not None: th.append((r, e))
        if th:
            mu = sum(e for _, e in th) / len(th) if len(th) >= 20 else 0.0
            for r, e in th:
                base = r['timing_reading'] - (ao.get('timing_head', 0.0) if r.get('obj_type') == 1 else ao.get('timing', 0.0)) - A0; r10 = r.get('knee_r10') or 0.0
                for q, v in enumerate(LV):
                    ls = base - KA * v
                    for nm_, lp in LP.items():
                        lc = r.get('limit_' + nm_.split(' ')[0]) or 0.0
                        if lc: z = (r10 - max(lp['low'], min(lp['high'], lp['mean'] + lp['slope'] * v))) / so; ls += lc * so * (z if z > 30 else math.log1p(math.exp(z)))
                    tq[q] += (e - mu) ** 2 * math.exp(-2.0 * ls)
        out['reading']['comfort'] = {'%s|%s' % (ar, hd): [nn, mm, len(th)] + ex + tq}
    return _round(out)
def _round(o): return {k: _round(v) for k, v in o.items()} if isinstance(o, dict) else [_round(v) for v in o] if isinstance(o, list) else float('%.6g' % o) if isinstance(o, float) else o
def _pool(a, b):
    for k, v in b.items():
        if k == 'v': continue
        if isinstance(v, dict): _pool(a.setdefault(k, {}), v)
        elif isinstance(v, list):
            o = a.get(k)
            if o is None: a[k] = list(v)
            else: a[k] = [x + y for x, y in zip(o, v)]
        elif k == 'peak_bpm': a[k] = max(a.get(k, 0.0), v)
        else: a[k] = a.get(k, 0) + v
    return a
def _show(R, own='miss_rate_own'):
    n = R[0]; h = R[3]
    if n <= 0: return dict(notes=0)
    m = R[4] / h if h else None; sd = math.sqrt(max(R[5] / h - m * m, 0.0)) if h else None
    return dict(notes=n, miss_rate=R[1] / n, accuracy=R[2] / n, timing_marks_lost=(R[0] - R[1]) - R[2], unstable_rate=None if sd is None else 10 * sd, offset_ms=m, **{own: R[6] / n})
def _comfort(bins, need, reach, S):
    """The highest value x (BPM, or spacing) at which the notes at x and just under it, at least `need` of them and no further down than `reach`, kept the comfort bar (the release's `comfort`: 0.85, iyc 2026-11-30 01:03)
    (100s count against it: 300 = 1, 100 = 1/3, 50 = 1/6, miss = 0). None when no value passes (iyc: show nothing). Works on the values themselves, not on bands."""
    xs = sorted(bins, reverse=True)
    for i, x in enumerate(xs):
        n = a = 0.0
        for y in xs[i:]:
            if y < x - reach: break
            n += bins[y][0]; a += bins[y][2]
            if n >= need: break
        if n >= need and a / n >= S['comfort']: return x
    return None
def _oneway(y, w, up):
    """the rates made to run one way (never down when up, never up when not): neighbours that break the order are pooled, weighted by their notes"""
    v = [[(a if up else -a), b, 1] for a, b in zip(y, w)]; i = 0
    while i < len(v) - 1:
        if v[i][0] > v[i + 1][0] + 1e-12:
            a, b = v[i], v[i + 1]; v[i] = [(a[0] * a[1] + b[0] * b[1]) / (a[1] + b[1]), a[1] + b[1], a[2] + b[2]]; del v[i + 1]; i = max(i - 1, 0)
        else: i += 1
    out = []
    for a in v: out += [a[0] if up else -a[0]] * a[2]
    return out
def _cross(x, r, target, up):
    for j in range(1, len(x)):
        if (r[j] >= target) if up else (r[j] <= target): return x[j - 1] + (x[j] - x[j - 1]) * (target - r[j - 1]) / (r[j] - r[j - 1])
    return None
def _limit(d, S, misses=True, extra=None):
    """A player's limit on one kind of tapping (iyc 2026-11-30 18:13: adopted). d = {BPM: record}. The rates in steps of limit_step_bpm from limit_from_bpm up, steps with fewer than
    limit_min_notes left out, each made to run one way; the player's own level is the slow end of that line. timing_limit_bpm = where the timing marks kept on the notes that were hit are
    limit_timing_drop under the own level; miss_limit_bpm = where the miss rate is limit_miss_factor times the own rate. status per number: found, not_reached (the data stops first),
    too_few (fewer than limit_min_steps steps with enough notes), not_measured (misses of jumps: they are aim misses)."""
    w = S['limit_step_bpm']; B = {}
    for b, R in d.items():
        if b >= S['limit_from_bpm'] and R[0] > R[1]: _add(B, int(b // w) * w, R)
    ks = [k for k in sorted(B) if B[k][0] >= S['limit_min_notes']]; x = [k + w / 2.0 for k in ks]; tm = [B[k][2] / (B[k][0] - B[k][1]) for k in ks]; mr = [B[k][1] / B[k][0] for k in ks]
    out = dict(curve=[], own_timing_marks=None, own_miss_rate=None, timing_limit_bpm=None, miss_limit_bpm=None, timing_status='too_few', miss_status='too_few' if misses else 'not_measured', fastest_bpm=x[-1] if x else None)
    t1 = _oneway(tm, [B[k][0] - B[k][1] for k in ks], False) if ks else []; m1 = _oneway(mr, [B[k][0] for k in ks], True) if ks else []
    for i, k in enumerate(ks):
        row = dict(bpm=x[i], notes=B[k][0], timing_marks=tm[i], timing_marks_one_way=t1[i]); row.update(dict(miss_rate=mr[i], miss_rate_one_way=m1[i]) if misses else {}); row.update(extra(k) if extra else {}); out['curve'].append(row)
    if len(ks) < S['limit_min_steps']: return out
    out['own_timing_marks'] = t1[0]; c = _cross(x, t1, t1[0] - S['limit_timing_drop'], False); out['timing_limit_bpm'] = c; out['timing_status'] = 'not_reached' if c is None else 'found'
    if misses:
        out['own_miss_rate'] = m1[0]; c = _cross(x, m1, m1[0] * S['limit_miss_factor'], True) if m1[0] > 0 else None; out['miss_limit_bpm'] = c; out['miss_status'] = 'not_reached' if c is None else 'found'
    return out
def _limits(P, S):
    runs = P.get('runs', {}); J = {}; 
    for k, R in P.get('jumps', {}).items():
        t, b = k.split('|'); _add(J.setdefault(t, {}), int(b), R)
    one = {}
    for t in ('s1', 's2'):
        for b, R in J.get(t, {}).items(): _add(one, b, R)
    alt = J.get('a', {}); share = lambda b: dict(single_tapped_share=(lambda s, a: s / (s + a) if s + a else None)(sum(R[0] for q, R in one.items() if int(q // S['limit_step_bpm']) * S['limit_step_bpm'] == b), sum(R[0] for q, R in alt.items() if int(q // S['limit_step_bpm']) * S['limit_step_bpm'] == b)))
    RK = {1: {}, 2: {}}
    for k, R in P.get('runs_key', {}).items():
        q, c, b = k.split('|'); RK[int(q)]['%s|%s' % (c, b)] = R
    bykey = {'%s_key_%d' % (nm, q): _limit(_by_bpm(RK[q], cs), S) for q in (1, 2) for nm, cs in (('bursts', (1,)), ('streams', (2,)), ('long_streams', (3, 4)))}
    return dict(bykey, bursts=_limit(_by_bpm(runs, (1,)), S), streams=_limit(_by_bpm(runs, (2,)), S), long_streams=_limit(_by_bpm(runs, (3, 4)), S), single_tap=_limit(one, S, False, share), single_tap_key_1=_limit(J.get('s1', {}), S, False), single_tap_key_2=_limit(J.get('s2', {}), S, False),
                rule=dict(timing_drop=S['limit_timing_drop'], miss_factor=S['limit_miss_factor'], step_bpm=S['limit_step_bpm'], min_notes=S['limit_min_notes']))
def _by_bpm(runs, classes):
    d = {}
    for k, R in runs.items():
        c, b = k.split('|')
        if int(c) in classes: _add(d, int(b), R)
    return d
def _bands(d, width, own):
    o = {}
    for x, R in d.items(): _add(o, math.floor(float(x) / width) * width, R)
    return [dict(low=k, high=k + width, **_show(o[k], own)) for k in sorted(o)]
def skill_stats(groups, release, levels=None):
    """groups: [{'id': ..., 'plays': [stats blocks]}]; levels is no longer used (the graph it fed was dropped by iyc 2026-11-30) and may be left out.
    Returns per group the numbers of every graph, by board. A number is None (or a list empty) when the group has nothing for it."""
    B = release['boards']; S = dict(DEFAULTS, **(B.get('skill_stats') or {})); PTS = B['points']['per_level']; REF = B['points']['reference_level']; out = []
    for g in groups:
        P = {}; n = 0; nt = 0
        for b in g.get('plays') or []:
            if b and b.get('v') in V_ACCEPTED: _pool(P, b); n += 1; nt += 'timing' in b
        if not n: out.append(dict(id=g.get('id'), plays=0, boards={}, timing=None)); continue
        A = P['aim']
        aim = dict(offset_pct_of_radius=100 * A['off'][1] / A['off'][0] if A['off'][0] else None, along_pct_of_jump=100 * A['along'][1] / A['along'][0] if A['along'][0] else None, near_miss_share_of_aim_misses=A['near'][2] / A['near'][1] if A['near'][1] else None, near_misses_per_1000_notes=1000 * A['near'][2] / A['near'][0] if A['near'][0] else None, on_circle_ms=A['on_circle'][1] / A['on_circle'][0] if A.get('on_circle') and A['on_circle'][0] else None)
        AC = P['aim_control']; CU = AC.get('cursor') or [0] * 10; CU = list(CU) + [0] * (10 - len(CU)); ac = dict(cursor=None if not CU[0] else dict(top_speed=CU[1] / CU[0], press_speed=CU[2] / CU[0], press_share_of_top=CU[3] / CU[0], hardest_braking=CU[4] / CU[0], jerk_rms=CU[5] / CU[0], top_speed_px=CU[6] / CU[0], press_speed_px=CU[7] / CU[0], hardest_braking_px=CU[8] / CU[0], jerk_rms_px=CU[9] / CU[0]), by_speed_change=[dict(doublings=float(k), speed_ratio=2 ** float(k), **_show(AC['by_change'][k], 'aim_miss_rate')) for k in sorted(AC['by_change'], key=float)], by_angle=[dict(low_deg=int(k), high_deg=int(k) + 15, notes=AC['by_angle'][k][0], aim_miss_rate=AC['by_angle'][k][1] / AC['by_angle'][k][0]) for k in sorted(AC['by_angle'], key=int)])
        runs = P.get('runs', {}); allb = _by_bpm(runs, (0, 1, 2, 3, 4)); CN = S['comfort_need']; CR = S['comfort_reach']
        speed = dict(by_bpm=_bands(allb, 10, 'tap_miss_rate'), comfort_bpm_bursts=_comfort(_by_bpm(runs, S['burst_classes']), CN['bursts'], CR['bpm'], S), peak_bpm_five_hits=P.get('peak_bpm') or None, limit=_limits(P, S))
        cls = lambda cs: _show(_sum(_by_bpm(runs, cs).values()), 'tap_miss_rate')
        streams = dict(comfort_bpm=_comfort(_by_bpm(runs, S['stream_classes']), CN['streams'], CR['bpm'], S), by_length=[dict(low=int(k), **_show(P['by_len'][k], 'tap_miss_rate')) for k in sorted(P.get('by_len', {}), key=int)], up_to_20=cls((0, 1, 2)), from_21_to_60=cls((3,)), from_61=cls((4,)))
        SP = P['spaced']; bs = _spacing(SP['by_spacing'], 0.0, S['spacing_classes']); Z = SP.get('miss_zone', {}); zn = Z.get('misses', 0); Hl = SP.get('hit_landing', {}); hn = Hl.get('hits', 0)
        spaced = dict(comfort_bpm=_comfort(_by_bpm(SP.get('runs', {}), (1, 2, 3, 4)), CN['spaced'], CR['bpm'], S), comfort_spacing_radii=(_comfort_up if S.get('spacing_rule') == 'all_smaller_pass' else _comfort)({k: v for k, v in bs.items() if k >= S.get('spacing_from_radii', 0.0)}, CN['spacing'], CR['spacing'], S), by_spacing=_bands(bs, 0.5, 'stream_aim_miss_rate'), miss_zone=None if not zn else {k: Z.get(k, 0) / zn for k in ('behind', 'ahead', 'side', 'outside', 'no_press')}, miss_zone_misses=zn, hit_landing=None if not hn else {k: Hl.get(k, 0) / hn for k in ('centre', 'behind', 'ahead', 'side')}, hit_landing_hits=hn, hit_grid=[dict(along=float(k.split('|')[0]), side=float(k.split('|')[1]), hits=v) for k, v in sorted(SP.get('hit_grid', {}).items(), key=lambda kv: tuple(float(z) for z in kv[0].split('|')))])
        F = P['finger']; finger = dict(funky=_show(F['funky'], 'tap_miss_rate'), plain=_show(F['plain'], 'tap_miss_rate'))
        R = P['reading']; rl = lambda d, key: [dict(key=k, notes=d[k][0], miss_rate=d[k][1] / d[k][0], reading_miss_rate=d[k][2] / d[k][0]) for k in sorted(d, key=key)]
        reading = dict(by_approach_rate=rl(R['by_ar'], float), by_clutter=rl(R['by_clutter'], int), by_difficulty=[dict(low_points=PTS * (float(k) - REF), high_points=PTS * (float(k) + 0.5 - REF), notes=R['by_hard'][k][0], miss_rate=R['by_hard'][k][1] / R['by_hard'][k][0], reading_miss_rate=R['by_hard'][k][2] / R['by_hard'][k][0]) for k in sorted(R['by_hard'], key=float)], by_overlap=rl(R['by_overlap'], str), hidden=rl(R['hd'], str), wrong_note_misses_per_1000_notes=1000 * R['wrong_note'] / R['notes'] if R['notes'] else None, ar_comfort=_ar_comfort(R.get('comfort') or {}, S.get('ar_comfort')))
        Sl = P['slider']; hs = _show(Sl['heads']); cs = _show(Sl['circles']); d = lambda k: None if hs.get(k) is None or cs.get(k) is None else hs[k] - cs[k]
        slider = dict(tails_dropped_share=Sl['tails_dropped'] / Sl['sliders'] if Sl['sliders'] else None, ticks_missed_share=Sl['ticks_missed'] / Sl['ticks'] if Sl['ticks'] else None, heads=hs, circles=cs, head_minus_circle_unstable_rate=d('unstable_rate'), head_minus_circle_offset_ms=d('offset_ms'))
        TMG = P.get('timing') or {}; tsh = lambda R: {k_: v_ for k_, v_ in _show(R).items() if k_ != 'miss_rate_own'}; TK = ('streams', 'jumps', 'slider_heads', 'other')
        timing = None if not nt else dict(plays=nt, **{k_: tsh(TMG.get(k_) or [0] * 7) for k_ in TK}, all=tsh(_sum([TMG[k_] for k_ in TK if k_ in TMG]) if TMG else [0] * 7))   # plays: how many of the group's plays carry the timing block (stats v 10); older stored plays have none until they are judged again
        out.append(dict(id=g.get('id'), plays=n, boards=dict(aim=aim, aim_control=ac, speed=speed, streams=streams, spaced_streams=spaced, finger_control=finger, reading=reading, slider_tech=slider), timing=timing))
    return out
def _ar_curve(C, AC):
    """one comfort curve (plain plays, or plays under Hidden): C = {approach rate as text: the pooled record}"""
    ED = [-99.0] + list(AC['steps']) + [99.0]; ns = len(ED) - 1; LV = list(AC['levels']); nl = len(LV); T = [[0.0] * (3 + 2 * nl) for _ in range(ns)]
    for k, rec in C.items():
        a = float(k); j = max(0, min(ns - 1, bisect.bisect_right(ED, a) - 1))
        for q, x in enumerate(rec): T[j][q] += x
    notes = [t[0] for t in T]; made = [t[1] for t in T]; hits = [t[2] for t in T]; tot = sum(notes); out = dict(by_ar=[], level=None, middle_low=None, middle_high=None, comfort_low=None, comfort_high=None, low_decided_by=None, high_decided_by=None, enough_low=False, enough_high=False, notes=tot)
    if tot <= 0: return out
    best = None   # the middle: the narrowest run of steps that holds half of the notes
    for a in range(ns):
        acc = 0.0
        for b in range(a, ns):
            acc += notes[b]
            if acc >= 0.5 * tot:
                if best is None or (b - a) < (best[1] - best[0]): best = (a, b)
                break
    a, b = best; M = sum(made); E = [sum(t[3 + q] for t in T) for q in range(nl)]; lev = None   # the level at which all these plays together are expected to hold the misses made
    if M > 0:
        for q in range(nl - 1):
            if E[q] >= M >= E[q + 1] and E[q] > E[q + 1] > 0: f = (math.log(E[q]) - math.log(M)) / (math.log(E[q]) - math.log(E[q + 1])); lev = LV[q] + f * (LV[q + 1] - LV[q]); break
    if lev is None: lev = LV[0] if (M > 0 and M >= E[0]) else LV[-1]
    q = max(0, min(nl - 2, int((lev - LV[0]) / (LV[1] - LV[0])))); f = max(0.0, min(1.0, (lev - LV[q]) / (LV[q + 1] - LV[q]))); at = lambda t, o: math.exp(math.log(max(t[o + q], 1e-300)) * (1 - f) + math.log(max(t[o + q + 1], 1e-300)) * f)
    ex = [at(t, 3) if t[0] else 0.0 for t in T]; tq = [at(t, 3 + nl) / t[2] if t[2] else None for t in T]; em = sum(ex[a:b + 1]); c = sum(made[a:b + 1]) / em if em > 0 else None; hm = sum(hits[a:b + 1]); tm = sum(tq[j] * hits[j] for j in range(a, b + 1) if tq[j] is not None) / hm if hm else None
    okm = [c is not None and c > 0 and c * ex[j] >= AC['min_expected_misses'] for j in range(ns)]; okt = [tm is not None and tm > 0 and tq[j] is not None and hits[j] >= AC['min_hits'] for j in range(ns)]
    cost = [made[j] / (c * ex[j]) if okm[j] else None for j in range(ns)]; tcost = [math.sqrt(tq[j] / tm) if okt[j] else None for j in range(ns)]; sm = [None] * ns; st = [None] * ns
    def side(idx, vals, wts, ok, dst):   # going out from the middle the smooth curve never falls: steps that break the order are pooled, weighed by their play
        js = [j for j in idx if ok[j]]
        if js:
            for j, v in zip(js, _oneway([vals[j] for j in js], [wts[j] for j in js], True)): dst[j] = max(1.0, v)
    for idx in (list(range(a - 1, -1, -1)), list(range(b + 1, ns))): side(idx, cost, [c * e if c else 0.0 for e in ex], okm, sm); side(idx, tcost, hits, okt, st)
    for j in range(a, b + 1): sm[j] = 1.0 if okm[j] else None; st[j] = 1.0 if okt[j] else None
    def edge(idx, low):
        for j in idx:
            zm = (made[j] - c * ex[j]) / math.sqrt(c * ex[j]) if okm[j] else 0.0
            by = 'misses' if (sm[j] is not None and sm[j] >= AC['miss_bar'] and zm >= AC['beyond_chance']) else 'timing' if (st[j] is not None and st[j] >= AC['timing_bar']) else None
            if by: return (ED[j + 1] if low else ED[j]), by
        return None, None
    lo, lob = edge(range(a - 1, -1, -1), True); hi, hib = edge(range(b + 1, ns), False); fin = lambda x: None if abs(x) > 90 else x
    out.update(level=lev, middle_low=fin(ED[a]), middle_high=fin(ED[b + 1]), comfort_low=lo, comfort_high=hi, low_decided_by=lob, high_decided_by=hib, enough_low=any(okm[j] or okt[j] for j in range(0, a)), enough_high=any(okm[j] or okt[j] for j in range(b + 1, ns)))
    out['by_ar'] = [dict(low=fin(ED[j]), high=fin(ED[j + 1]), notes=notes[j], misses=made[j], expected_misses=(c * ex[j] if c else None), hits=hits[j], miss_cost=cost[j], miss_cost_smooth=sm[j], timing_cost=tcost[j], timing_cost_smooth=st[j], in_middle=a <= j <= b) for j in range(ns) if notes[j]]
    return out
def _ar_comfort(C, AC):
    """the player's own approach-rate comfort (the app's round 5; iyc 2026-12-06 and 2026-12-07): against the player's own middle, plain plays and plays under Hidden apart. None when there is nothing to go by."""
    if not C or not AC: return None
    return dict(plain=_ar_curve({k.split('|')[0]: v for k, v in C.items() if k.endswith('|0')}, AC), hidden=_ar_curve({k.split('|')[0]: v for k, v in C.items() if k.endswith('|1')}, AC), miss_bar=AC['miss_bar'], timing_bar=AC['timing_bar'])
def _spacing(d, least, classes=(0, 1, 2, 3, 4)):
    """notes in runs by spacing: only runs of the length classes given, and only moves at least this stream-like"""
    o = {}
    for k, R in d.items():
        sp, c = k.split('|')
        if int(c) in classes: _add(o, float(sp), R)
    return o
def _comfort_up(bins, need, reach, S):
    """The largest spacing x such that x and every smaller spacing passes (iyc 2026-11-30): going up from the tightest spacing, each value is judged on the notes at it
    and just under it (at least `need`, no further down than `reach`); the first value that fails ends it. Values with too few notes to judge are passed over."""
    xs = sorted(bins); best = None
    for i, x in enumerate(xs):
        n = a = 0.0
        for y in reversed(xs[:i + 1]):
            if y < x - reach: break
            n += bins[y][0]; a += bins[y][2]
            if n >= need: break
        if n < need: continue
        if a / n < S['comfort']: break
        best = x
    return best
def _sum(rs):
    o = [0.0] * 7
    for r in rs: o = [x + y for x, y in zip(o, r)]
    return o
def beat_lengths(osu_text):
    """the map's tempo: the times (map ms) and beat lengths (ms) of its uninherited timing points, in order"""
    out = []; sec = False
    for l in osu_text.split('\n'):
        l = l.strip()
        if l.startswith('['): sec = l == '[TimingPoints]'; continue
        if sec and l and not l.startswith('//'):
            p = l.split(',')
            try:
                t = float(p[0]); bl = float(p[1])
                if bl > 0 and bl == bl and bl != float('inf') and (len(p) < 7 or p[6].strip() != '0'): out.append((t, bl))
            except (ValueError, IndexError): pass
    out.sort(); return [a for a, _ in out], [b for _, b in out]
