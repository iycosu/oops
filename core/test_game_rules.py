"""oO!ps core: the check of the game's own numbers (standing rule, iyc 2026-12-16 17:45 and 18:19). Run: python test_game_rules.py [folder of more code to scan ...]
A  game_rules.py against a table of the game's windows worked by hand (so a slip in game_rules.py itself shows)
B  the map reader and the judge against game_rules.py, for No Mod, Hard Rock, Easy, Double Time, Half Time and their pairs: OD, AR, CS, rate of play, circle radius, time on screen
C  the expected side (expected numbers, rulers, prediction call) writes no 100 or 50 window by hand: it has to take them from game_rules.hit_windows
D  no script writes a game number by hand in a place game_rules.KNOWN_SITES does not list, or more often than it lists (a new script has to read game_rules.py)
'--list' prints the places found, in the form KNOWN_SITES takes. Exit code 1 on any failure."""
import os, re, sys, glob, math
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
import game_rules as G
BAD = []
def ok(name, good, more=''):
    print('%-4s %s  %s' % ('ok' if good else 'FAIL', name, '' if good else '<<<<<< ' + str(more)))
    if not good: BAD.append(name)
def near(a, b, tol): return abs(float(a) - float(b)) <= tol

# ---- A: the windows by hand (map's OD after Hard Rock or Easy, rate) -> 300, 100, 50 window in real ms
HAND = [((8, 1.0), (31.5, 75.5, 119.5)), ((8, 1.5), (21.0, 50.3333, 79.6667)), ((8, 0.75), (42.0, 100.6667, 159.3333)), ((10, 1.0), (19.5, 59.5, 99.5)), ((10, 1.5), (13.0, 39.6667, 66.3333)),
        ((5, 0.75), (66.0, 132.6667, 199.3333)), ((9.3, 1.0), (23.5, 64.5, 106.5)), ((0, 1.0), (79.5, 139.5, 199.5)), ((4, 1.0), (55.5, 107.5, 159.5))]
ok('A  the hit windows of game_rules.py equal the table worked by hand', all(all(near(x, y, 0.001) for x, y in zip(G.hit_windows(*k), v)) for k, v in HAND), [(k, G.hit_windows(*k)) for k, v in HAND if not all(near(x, y, 0.001) for x, y in zip(G.hit_windows(*k), v))][:2])
ok('A  all three windows shrink by the same share at a rate of play', all(near(G.hit_windows(od, r)[i] * r, G.hit_windows(od, 1.0)[i], 1e-9) for od in (3, 6.5, 8, 9.8, 10) for r in (0.75, 1.3, 1.5) for i in range(3)))
ok('A  time on screen at AR 0, 5, 9, 10, 11', [G.preempt(a) for a in (0, 5, 9, 10, 11)] == [1800.0, 1200.0, 600.0, 450.0, 300.0], [G.preempt(a) for a in (0, 5, 9, 10, 11)])
ok('A  lazer accuracy: 1 hundred in 100 notes = 99.33%', near(G.accuracy(99, 1, 0, 0), 99.3333, 0.001))

# ---- B: the map reader and the judge
OSU = """osu file format v14

[General]
StackLeniency: 0.7
Mode: 0

[Difficulty]
HPDrainRate:5
CircleSize:%s
OverallDifficulty:%s
ApproachRate:%s
SliderMultiplier:1.4
SliderTickRate:1

[TimingPoints]
0,400,4,2,0,50,1,0

[HitObjects]
100,100,1000,1,0,0:0:0:0:
200,150,1400,1,0,0:0:0:0:
300,200,1800,1,0,0:0:0:0:
100,300,2200,2,0,L|240:300,1,140
"""
def readers():
    out = []
    try:
        import mapnotes; out.append(('the map reader', mapnotes))
    except Exception as e: ok('B  the map reader can be loaded', False, e)
    try:
        import judge
        if hasattr(judge, 'prep') and hasattr(judge, 'mods_dict'): out.append(('the judge', judge))
    except Exception as e: ok('B  the judge can be loaded', False, e)
    return out
CASES = [(od, ar, cs, mods) for (od, ar, cs) in ((8, 9, 4), (9.3, 9.6, 4.2), (5, 5, 3), (7, 8, 5.5)) for mods in ('NM', 'HR', 'EZ', 'DT', 'HT', 'HRDT', 'EZHT', 'EZDT', 'HRHT')]
for name, M in readers():
    worst = dict(od=0.0, ar=0.0, cs=0.0, rate=0.0, radius=0.0, preempt=0.0); err = None
    for od, ar, cs, mods in CASES:
        try:
            P = M.prep(OSU % (cs, od, ar), M.mods_dict('' if mods == 'NM' else mods, ''))
        except Exception as e: err = '%s: %r' % (mods, e); break
        o2, a2, c2, r2 = G.apply_mods(od, ar, cs, '' if mods == 'NM' else mods)
        for k, got, want in (('od', P['OD'], o2), ('ar', P['AR'], a2), ('cs', P['CS'], c2), ('rate', P['rate'], r2), ('radius', P['radius'], G.circle_radius(c2)), ('preempt', P['preempt'], G.preempt(a2))):
            worst[k] = max(worst[k], abs(float(got) - float(want)))
    ok('B  %s reads every case' % name, err is None, err)
    if err is None:
        ok('B  %s: OD, AR, CS and the rate of play after the mods' % name, max(worst['od'], worst['ar'], worst['cs'], worst['rate']) < 1e-6, worst)
        ok('B  %s: circle radius, with lazer x 1.00041 (core 1.0.24)' % name, worst['radius'] < 2e-3, worst['radius'])
        ok('B  %s: time on screen, cut to a whole ms as lazer does (core 1.0.24)' % name, worst['preempt'] < 1e-9, worst['preempt'])

# ---- C and D: numbers written by hand
PAT = {'300 window by hand (80 - 6 x OD)': r'\b80(\.0)?\s*-\s*6(\.0)?\s*\*', '100 window by hand (140 - 8 x OD)': r'\b140(\.0)?\s*-\s*8(\.0)?\s*\*', '50 window by hand (200 - 10 x OD)': r'\b(200|199\.5)(\.0)?\s*-\s*10(\.0)?\s*\*',
       'time on screen by hand': r'\b1200\s*[-+]\s*(600|750)\b', 'circle scale by hand': r'0\.7\s*\*\s*\(\s*CS', 'circle radius by hand': r'\b64\s*\*\s*scale', 'Hard Rock by hand': r'(OD|AR)\s*\*\s*1\.4\b|CS\s*\*\s*1\.3\b',
       'Hard Rock flip by hand': r'\b384\s*-', 'slider tail leniency by hand': r'-\s*36(\.0)?\b(?!\d)', 'follow circle by hand': r'=\s*2\.4\b', 'stack offset by hand': r'-6\.4\b', 'miss window by hand': r'wmiss\s*=\s*400\b'}
EXPECTED_SIDE = ('expect.py', 'predict.py', 'rulers.py', 'read16.py', 'table_read.py', 'play.py', 'oops.py', 'claims16.py')
def scan(folder):
    found = {}
    for p in sorted(glob.glob(os.path.join(folder, '*.py'))):
        b = os.path.basename(p)
        if b in ('game_rules.py', 'test_game_rules.py'): continue
        lines = [l for l in open(p, encoding='utf-8', errors='replace').read().split('\n') if not l.lstrip().startswith('#')]
        for what, rx in PAT.items():
            n = sum(1 for l in lines if re.search(rx, l))
            if n: found.setdefault(b, {})[what] = n
    return found
FOLDERS = [HERE] + [a for a in sys.argv[1:] if not a.startswith('--')]
for fo in FOLDERS:
    F = scan(fo); tag = 'the core' if fo == HERE else os.path.basename(os.path.normpath(fo))
    if '--list' in sys.argv:
        print('KNOWN_SITES[%r] = {' % tag); [print('    %r: %r,' % (b, F[b])) for b in sorted(F)]; print('}'); continue
    if fo == HERE:
        bad = {b: {w: n for w, n in F.get(b, {}).items() if w.startswith(('100 window', '50 window'))} for b in EXPECTED_SIDE}; bad = {b: v for b, v in bad.items() if v}
        ok('C  the expected side writes no 100 or 50 window by hand', not bad, bad)
    K = G.KNOWN_SITES.get(tag, {}); new = {}; fewer = [0]   # a known file that is not in this folder (the build parts judge_body.py, judge_front.py, map_body.py are not shipped) or holds fewer lines is fine; MORE than known fails
    for b in sorted(set(F) | set(K)):
        for w in sorted(set(F.get(b, {})) | set(K.get(b, {}))):
            if F.get(b, {}).get(w, 0) > K.get(b, {}).get(w, 0): new.setdefault(b, {})[w] = '%d in the code, %d known' % (F.get(b, {}).get(w, 0), K.get(b, {}).get(w, 0))
            elif F.get(b, {}).get(w, 0) < K.get(b, {}).get(w, 0): fewer[0] += K.get(b, {}).get(w, 0) - F.get(b, {}).get(w, 0)
    ok('D  %s: no game number written by hand outside the known places (%d known lines in %d files; %d lines found, %d fewer than known)' % (tag, sum(sum(v.values()) for v in K.values()), len(K), sum(sum(v.values()) for v in F.values()), fewer[0]), not new, new)
if '--list' not in sys.argv:
    print('\n%s (lazer %s)' % ('ALL OK' if not BAD else '%d FAILED' % len(BAD), G.LAZER_RELEASE)); sys.exit(1 if BAD else 0)
