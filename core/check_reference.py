"""check_reference.py - proves a copy of the core gives the release's numbers: runs the three calls on the reference plays and compares with the stored outputs.
Usage: python3 check_reference.py <release folder> <folder holding the reference maps' .osu files, searched through all subfolders by md5>
Text and whole numbers must be equal; other numbers may differ by one part in 100,000 (different machines round the last digits differently)."""
import sys, os, json, hashlib
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import oops
def diff(a, b, path, out):
    if isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(set(a) | set(b)): out.append(path + '/' + str(k) + ': only on one side') if (k in a) != (k in b) else diff(a[k], b[k], path + '/' + str(k), out)
    elif isinstance(a, (list, tuple)) and isinstance(b, (list, tuple)):
        if len(a) != len(b): out.append(path + ': length %d against %d' % (len(a), len(b)))
        else: [diff(x, y, path + '[%d]' % i, out) for i, (x, y) in enumerate(zip(a, b))]
    elif isinstance(a, float) or isinstance(b, float):
        if a is None or b is None or isinstance(a, (str, bool)) or isinstance(b, (str, bool)) or abs(a - b) > 1e-5 * max(1.0, abs(a), abs(b)): out.append(path + ': %r against %r' % (a, b))
    elif a != b: out.append(path + ': %r against %r' % (a, b))
def stats_of(plays, REL):
    """skill_stats over the reference plays that carry a stats block: one group for all of them and one for each"""
    bl = [(p['header']['replay_sha256'][:8], p['stats']) for p in plays if p.get('stats')]; return oops.skill_stats([dict(id='all', plays=[b for _, b in bl])] + [dict(id=h, plays=[b]) for h, b in bl] + [dict(id='none', plays=[])], REL)
def trace_of(osr, osu, REL):
    """cursor_trace of one reference play, thinned to every 50th frame (the whole trace is about 0.7 MB)"""
    T = oops.cursor_trace(osr, osu, REL); return {k: (v[::50] if isinstance(v, list) else v) for k, v in T.items()}
def run(release_dir, maps_dir):
    REL = oops.load_release(release_dir); R = os.path.join(release_dir, 'reference'); idx = json.load(open(os.path.join(R, 'reference.json'))); want = {p['map_md5'] for p in idx['plays']}; found = {}
    for d, _, fs in os.walk(maps_dir):
        for f in fs:
            if f.lower().endswith('.osu') or '.' not in f:   # lazer keeps files under their hash, without an ending
                p = os.path.join(d, f)
                try:
                    if os.path.getsize(p) < 5_000_000:
                        h = hashlib.md5(open(p, 'rb').read()).hexdigest()
                        if h in want: found[h] = p
                except OSError: pass
    plays = []; tables = {}; ttab = {}; bad = 0; rj = lambda x: json.loads(json.dumps(x))
    for p in idx['plays']:
        if p['map_md5'] not in found: print('%s: the map is not here (%s - %s [%s], md5 %s)' % (p['name'], p['artist'], p['title'], p['difficulty'], p['map_md5'])); bad += 1; continue
        osu = open(found[p['map_md5']], 'rb').read(); osr = open(os.path.join(R, p['replay']), 'rb').read(); P = oops.score_play(osr, osu, REL, notes=True); M = oops.score_map(osu, P['header']['key_mods'], P['header']['key_settings'], REL); out = []
        diff(rj(M), json.load(open(os.path.join(R, p['expected_map']))), 'map', out); diff(rj(P), json.load(open(os.path.join(R, p['expected_play']))), 'play', out); print('%s (%s [%s] %s): %s' % (p['name'], p['title'], p['difficulty'], p['mods'], 'same' if not out else '%d differences, first: %s' % (len(out), out[:3]))); bad += bool(out)
        q = dict(P); q['notes'] = {}; plays.append(q); tables[tuple(P['map_key'])] = M['expected']; ttab[tuple(P['map_key'])] = M.get('expected_unstable_rate')
    if len(plays) == len(idx['plays']):
        out = []; diff(rj(oops.levels(plays, tables, REL, timing_tables=ttab)), json.load(open(os.path.join(R, idx['expected_levels']))), 'levels', out); print('levels: %s' % ('same' if not out else '%d differences, first: %s' % (len(out), out[:3]))); bad += bool(out)
    if len(plays) == len(idx['plays']) and idx.get('expected_stats'):
        out = []; diff(rj(stats_of(plays, REL)), json.load(open(os.path.join(R, idx['expected_stats']))), 'stats', out); print('skill stats: %s' % ('same' if not out else '%d differences, first: %s' % (len(out), out[:3]))); bad += bool(out)
    if idx.get('expected_trace') and idx['plays'][0]['map_md5'] in found:
        out = []; diff(rj(trace_of(open(os.path.join(R, idx['plays'][0]['replay']), 'rb').read(), open(found[idx['plays'][0]['map_md5']], 'rb').read(), REL)), json.load(open(os.path.join(R, idx['expected_trace']))), 'trace', out); print('cursor trace: %s' % ('same' if not out else '%d differences, first: %s' % (len(out), out[:3]))); bad += bool(out)
    print('REFERENCE CHECK ' + ('PASSED' if not bad else 'FAILED')); return not bad
if __name__ == '__main__': sys.exit(0 if run(sys.argv[1], sys.argv[2]) else 1)
