"""core/mapnotes.py - oO!ps scoring core, part 2a: one beatmap under one mod combination, measured note by note.

    map_notes(osu_bytes, mods, mod_settings) -> {'format_version', 'key', 'map': {...}, 'notes': [...]}
    map_key(osu_bytes, mods, mod_settings)   -> the canonical map-and-mods key

Standard library only. No paths, no tables, nothing about a play or a player. Made by build_map.py from the measuring code of note-harvest.py and replay-ur.py (their
definitions copied unchanged) plus the front at the end; checked map for map against the stored note features, slider checkpoints and note positions (test_map.py).
lazer's own strain values (the lz_ columns) are not produced: nothing on the scoring path reads them."""
import struct, lzma, json, math, statistics, re, bisect, collections
from collections import defaultdict
# ---- from replay-ur.py (unchanged) ----
MAP_MOD_ORDER = ["EZ", "HD", "HR", "DT", "HT", "FL", "DA", "TC"]
MOD_ALIAS = {"NC": "DT", "DC": "HT"}
def canon_mods(mods):
    if mods in ("*",): return "*"
    acr = re.findall(r"[A-Z]{2}", re.sub(r"\([^)]*\)", "", mods or ""))
    keep = {MOD_ALIAS.get(a, a) for a in acr} & set(MAP_MOD_ORDER)
    return "".join(m for m in MAP_MOD_ORDER if m in keep) or "NM"
def canon_settings(mods, ms):
    """only the settings of mods that stay in the map key (DT speed, DA values), in a fixed order"""
    keep = set(re.findall(r"[A-Z]{2}", canon_mods(mods)))
    parts = sorted(p for p in re.findall(r"[A-Z]{2}\([^)]*\)", ms or "") if MOD_ALIAS.get(p[:2], p[:2]) in keep)
    return " ".join(MOD_ALIAS.get(p[:2], p[:2]) + p[2:] for p in parts)
B=b''
def hdr(ref):
    h=B[ref:ref+8]; assert h[:4]==b'AAAA', (ref,h)
    f=h[4]; size=(h[5]<<16)|(h[6]<<8)|h[7]
    return dict(inner=bool(f&0x80),refs=bool(f&0x40),ctx=bool(f&0x20),wtype=(f>>3)&3,width=(1<<(f&7))>>1,size=size,flags=f)
def ints(ref):
    h=hdr(ref); w=h['width']; n=h['size']; d=B[ref+8:]
    if h['wtype']!=0: raise ValueError('not int array',h)
    if w==0: return [0]*n
    if w>=8:
        fmt={8:'b',16:'h',32:'i',64:'q'}[w]; return list(struct.unpack_from('<%d%s'%(n,fmt),d,0))
    out=[]
    for i in range(n):
        bit=i*w; byte=d[bit//8]; out.append((byte>>(bit%8))&((1<<w)-1))
    return out
def uints(ref):
    h=hdr(ref); w=h['width']; return [v & ((1<<w)-1) if v<0 and w<64 else v for v in ints(ref)]
def rows(tree_ref, base=0):
    """yield (objkey, cluster_array, index_in_cluster) for every row"""
    h=hdr(tree_ref); a=ints(tree_ref)
    if h['inner']:
        kref=a[0]; kids=a[3:]
        depth=a[1]>>1
        offs=uints(kref) if (kref and kref%2==0) else [i<<(8*depth) for i in range(len(kids))]
        for o,r in zip(offs,kids): yield from rows(r, base+o)
        return
    k=a[0]
    keys=list(range(k>>1)) if k%2==1 else uints(k)
    for i,kk in enumerate(keys): yield base+kk, a, i
def read_osu(text):
    sec=None; d={}; tps=[]; objs=[]; ver=14
    for line in text.splitlines():
        line=line.strip()
        if line.startswith('osu file format v'):
            try: ver=int(line.split('v')[-1])
            except: pass
        if not line or line.startswith('//'): continue
        if line.startswith('['): sec=line[1:-1]; continue
        if sec in ('General','Difficulty') and ':' in line:
            k,v=line.split(':',1); d[k.strip()]=v.strip()
        elif sec=='TimingPoints':
            p=line.split(',')
            if len(p)>=2: tps.append((float(p[0]),float(p[1]), (p[6].strip()=='1') if len(p)>6 else float(p[1])>0))
        elif sec=='HitObjects':
            p=line.split(',')
            x,y,t,typ=float(p[0]),float(p[1]),int(float(p[2])),int(p[3])
            o=dict(x=x,y=y,t=t,kind='circle' if typ&1 else 'slider' if typ&2 else 'spinner' if typ&8 else 'other',newcombo=bool(typ&4))
            if typ&2:
                o['slides']=int(p[6]); o['length']=float(p[7]) if len(p)>7 else 0.0
                pts=p[5].split('|')[1:]; last=pts[-1].split(':') if pts else [x,y]
                o['endpos']=(float(last[0]),float(last[1])) if o['slides']%2==1 else (x,y)
                o['ctype']=p[5].split('|')[0]; o['cpts']=[(x,y)]+[(float(a.split(':')[0]),float(a.split(':')[1])) for a in pts if ':' in a]
            if typ&8: o['end']=int(p[5])
            objs.append(o)
    OD=float(d.get('OverallDifficulty',5)); AR=float(d.get('ApproachRate',OD)); CS=float(d.get('CircleSize',5))
    SM=float(d.get('SliderMultiplier',1.4)); SL=float(d.get('StackLeniency',0.7))
    # slider end times
    tps.sort(key=lambda z:z[0]); uninh=[z for z in tps if z[2]]
    for o in objs:
        if o['kind']!='slider': continue
        bl=next((z[1] for z in reversed(uninh) if z[0]<=o['t']), uninh[0][1] if uninh else 500)
        sv=1.0
        for z in tps:
            if z[0]>o['t']: break
            if not z[2] and z[1]<0: sv=max(0.1,min(10,-100/z[1]))
            elif z[2]: sv=1.0
        dur=o['length']/(SM*100*sv)*bl*o['slides']
        o['end']=o['t']+dur
        o['sv']=sv; o['sm']=SM; o['vel']=SM*100*sv/bl if bl>0 else 0
    return dict(OD=OD,AR=AR,CS=CS,SL=SL,ver=ver,objs=objs,TR=float(d.get('SliderTickRate',1) or 1))
def apply_mods(mp, mods):
    OD,AR,CS=mp['OD'],mp['AR'],mp['CS']
    if 'DA' in mods:
        s=mods['DA']; OD=s.get('overall_difficulty',OD); AR=s.get('approach_rate',AR); CS=s.get('circle_size',CS)
    if 'HR' in mods: OD=min(10,OD*1.4); AR=min(10,AR*1.4); CS=min(10,CS*1.3)
    if 'EZ' in mods: OD*=0.5; AR*=0.5; CS*=0.5
    rate=1.0
    for a,dflt in (('DT',1.5),('NC',1.5),('HT',0.75),('DC',0.75)):
        if a in mods: rate=mods[a].get('speed_change',dflt)
    return OD,AR,CS,rate,('HR' in mods)
def _stack(objs, preempt, SL, scale, ver):
    """osu! stacking (v6+ algorithm). Sets o['sx'],o['sy']."""
    n=len(objs); h=[0]*n; thr=preempt*SL; D=3
    end=lambda o:o.get('end',o['t'])
    pos=lambda o:(o['x'],o['y'])
    epos=lambda o:o.get('endpos',pos(o)) if o['kind']=='slider' else pos(o)
    dist=lambda a,b: math.hypot(a[0]-b[0],a[1]-b[1])
    for i in range(n-1,0,-1):
        o=objs[i]
        if h[i]!=0 or o['kind']=='spinner': continue
        if o['kind']=='circle':
            n2=i-1
            while n2>=0:
                p=objs[n2]
                if p['kind']=='spinner': n2-=1; continue
                if o['t']-end(p)>thr: break
                if p['kind']=='slider' and dist(epos(p),pos(o))<D:
                    off=h[i]-h[n2]+1
                    for j in range(n2+1,i+1):
                        if dist(epos(p),pos(objs[j]))<D: h[j]-=off
                    break
                if dist(pos(p),pos(o))<D:
                    h[n2]=h[i]+1; i2=n2; o=p; i=n2
                n2-=1
        elif o['kind']=='slider':
            n2=i-1
            while n2>=0:
                p=objs[n2]
                if p['kind']=='spinner': n2-=1; continue
                if o['t']-p['t']>thr: break
                if dist(epos(p),pos(o))<D:
                    h[n2]=h[i]+1; o=p; i=n2
                n2-=1
    for k,o in enumerate(objs):
        off=h[k]*scale*-6.4
        o['sx']=o['x']+off; o['sy']=o['y']+off
STREAM_MS, STREAM_MIN = 110, 5
STREAM_MAX_W, TURN_MIN_W, TURN_DEG, TURN_SHARE = 2.5, 2.0, 100, 0.5
def _end_xy(o):
    return o['endpos'] if o['kind']=='slider' and 'endpos' in o else (o['sx'],o['sy'])
def _step(targets, k):
    ex,ey=_end_xy(targets[k-1]); return math.hypot(targets[k]['sx']-ex, targets[k]['sy']-ey)
def _turn(targets, k):   # 0 = straight on, 180 = straight back
    ex,ey=_end_xy(targets[k-1]); ax,ay=targets[k]['sx']-ex,targets[k]['sy']-ey
    ex,ey=_end_xy(targets[k]); bx,by=targets[k+1]['sx']-ex,targets[k+1]['sy']-ey
    n=math.hypot(ax,ay)*math.hypot(bx,by)
    return math.degrees(math.acos(max(-1.0,min(1.0,(ax*bx+ay*by)/n)))) if n else None
def _jump_pattern(targets, i, j, diam):
    st=sorted(_step(targets,k)/diam for k in range(i+1,j+1))
    if st[(len(st)-1)//2]<TURN_MIN_W: return False
    back=n=0
    for k in range(i+1,j):
        if _step(targets,k)<0.3*diam or _step(targets,k+1)<0.3*diam: continue
        a=_turn(targets,k)
        if a is None: continue
        n+=1; back+=a>TURN_DEG
    return n>0 and back/n>=TURN_SHARE
def stream_notes(targets, rate, radius=None):
    n=len(targets); out=[False]*n; i=0
    diam=2*radius if radius else None
    while i<n:
        j=i
        while j+1<n and (targets[j+1]['t']-targets[j]['t'])/rate<=STREAM_MS and (diam is None or _step(targets,j+1)<=STREAM_MAX_W*diam): j+=1
        if j-i+1>=STREAM_MIN and (diam is None or not _jump_pattern(targets,i,j,diam)):
            for k in range(i,j+1): out[k]=True
        i=j+1
    return out
SPACED_TOUCH = 0.9
AIM_EDGES = (0.70, 1.06, 1.52)
TAP_EDGES = (2.26, 3.92, 7.02)
def note_buckets(targets, rate, radius):
    A=S=0.0; prev=None; out=[]
    for o in targets:
        if prev is not None:
            dt=max(25.0,(o['t']-prev['t'])/rate)
            if prev['kind']=='slider' and 'endpos' in prev:
                px,py=prev['endpos']; dt2=max(25.0,(o['t']-prev.get('end',prev['t']))/rate)
            else: px,py=prev['sx'],prev['sy']; dt2=dt
            dist=math.hypot(o['sx']-px,o['sy']-py)/radius
            A=A*0.15**(dt/1000)+dist/(dt2/1000)/100
            S=S*0.3**(dt/1000)+1000/dt/10
        a=sum(A>e for e in AIM_EDGES); t=sum(S>e for e in TAP_EDGES)
        out.append(a*4+t); prev=o
    return out
def _bezier_big(pts, n):
    """patched in: a bezier curve of very many control points (hand-drawn slider art: hundreds of points). The copied way below costs points x points x samples and took
    minutes on such a slider; this gives the same curve from the Bernstein form (points x samples), at no more than 2,000 samples."""
    M=len(pts)-1; lg=[math.lgamma(M+1)-math.lgamma(i+1)-math.lgamma(M-i+1) for i in range(M+1)]; out=[pts[0]]
    for s in range(1,n):
        t=s/n; a=math.log(t); b=math.log(1-t); x=y=0.0
        for i in range(M+1):
            w=math.exp(lg[i]+i*a+(M-i)*b); x+=w*pts[i][0]; y+=w*pts[i][1]
        out.append((x,y))
    out.append(pts[-1]); return out
def _bezier(pts, n=None):
    n=n or max(8, int(sum(math.hypot(pts[i][0]-pts[i-1][0],pts[i][1]-pts[i-1][1]) for i in range(1,len(pts)))/4))
    if len(pts)*len(pts)*n>20000000: return _bezier_big(pts, min(n, 2000))   # patched: only where the copied way would take seconds or minutes
    out=[]
    for s in range(n+1):
        t=s/n; q=list(pts)
        while len(q)>1: q=[(q[i][0]+(q[i+1][0]-q[i][0])*t, q[i][1]+(q[i+1][1]-q[i][1])*t) for i in range(len(q)-1)]
        out.append(q[0])
    return out
def _arc(a, b, c):
    (ax,ay),(bx,by),(cx,cy)=a,b,c
    d=2*(ax*(by-cy)+bx*(cy-ay)+cx*(ay-by))
    if abs(d)<1e-3: return None
    A=ax*ax+ay*ay; B=bx*bx+by*by; C=cx*cx+cy*cy
    ux=(A*(by-cy)+B*(cy-ay)+C*(ay-by))/d; uy=(A*(cx-bx)+B*(ax-cx)+C*(bx-ax))/d
    r=math.hypot(ax-ux,ay-uy); t0=math.atan2(ay-uy,ax-ux); t2=math.atan2(cy-uy,cx-ux)
    # direction: the arc from a to c that passes through b
    t1=math.atan2(by-uy,bx-ux); tw=2*math.pi
    up=lambda t:(t-t0)%tw
    if up(t1)<=up(t2): t2=t0+up(t2)
    else: t2=t0-((t0-t2)%tw)
    n=max(8,int(abs(t2-t0)*r/4))
    return [(ux+r*math.cos(t0+(t2-t0)*i/n), uy+r*math.sin(t0+(t2-t0)*i/n)) for i in range(n+1)]
def _catmull(pts):
    out=[]
    for i in range(len(pts)-1):
        p0=pts[i-1] if i>0 else pts[i]; p1=pts[i]; p2=pts[i+1]; p3=pts[i+2] if i+2<len(pts) else (2*p2[0]-p1[0],2*p2[1]-p1[1])
        for s in range(50):
            t=s/50; t2=t*t; t3=t2*t
            out.append(tuple(0.5*(2*p1[k]+(-p0[k]+p2[k])*t+(2*p0[k]-5*p1[k]+4*p2[k]-p3[k])*t2+(-p0[k]+3*p1[k]-3*p2[k]+p3[k])*t3) for k in (0,1)))
    out.append(pts[-1]); return out
def slider_path(o):
    """polyline of the slider body (stacked, HR-flipped like the head), cut or extended to its pixel length:
    (points, cumulative lengths)"""
    pts=o.get('cpts') or [(o['x'],o['y'])]
    ct=o.get('ctype','B')
    if ct=='P' and len(pts)==3: poly=_arc(*pts) or _bezier(pts)
    elif ct=='L': poly=list(pts)
    elif ct=='C': poly=_catmull(pts)
    else:
        poly=[]; seg=[pts[0]]
        for p in pts[1:]:
            if p==seg[-1] and len(seg)>1: poly+=_bezier(seg) if len(seg)>2 else seg; seg=[p]
            else: seg.append(p)
        poly+=_bezier(seg) if len(seg)>2 else seg
    cum=[0.0]
    for i in range(1,len(poly)): cum.append(cum[-1]+math.hypot(poly[i][0]-poly[i-1][0],poly[i][1]-poly[i-1][1]))
    L=o.get('length') or cum[-1]
    if len(poly)<2: poly=[pts[0],pts[0]]; cum=[0.0,0.0]
    if cum[-1]<L and cum[-1]>0:   # extend the last segment
        (x0,y0),(x1,y1)=poly[-2],poly[-1]; s=math.hypot(x1-x0,y1-y0) or 1; e=L-cum[-1]
        poly.append((x1+(x1-x0)/s*e, y1+(y1-y0)/s*e)); cum.append(L)
    return poly, cum, L
def _path_at(path, d):
    poly,cum,L=path; d=max(0.0,min(L,d))
    i=bisect.bisect_left(cum,d)
    if i<=0: return poly[0]
    if i>=len(cum): return poly[-1]
    f=0 if cum[i]==cum[i-1] else (d-cum[i-1])/(cum[i]-cum[i-1])
    return (poly[i-1][0]+(poly[i][0]-poly[i-1][0])*f, poly[i-1][1]+(poly[i][1]-poly[i-1][1])*f)
_EVENTS = None   # inside one map_notes() call: a slider's events, built once (the measuring functions each ask for them)
def slider_events(o, tick_rate, ver):
    if _EVENTS is None: return _slider_events(o, tick_rate, ver)
    k = (id(o), tick_rate, ver)
    if k not in _EVENTS: _EVENTS[k] = (o, _slider_events(o, tick_rate, ver))
    return _EVENTS[k][1]
def _slider_events(o, tick_rate, ver):
    """lazer SliderEventGenerator: ticks and repeats (each can break combo) and the tail (scored a little before the end,
    never breaks combo). Returns path, [(time, progress 0..1, kind 'tick'|'repeat')], (tail time, tail progress), span ms."""
    path=slider_path(o); L=path[2]
    vel=o['vel']; slides=max(1,o['slides'])
    span=L/vel if vel>0 else 0
    tick_d=o['sm']*100*o['sv']/tick_rate*(1/o['sv'] if ver<8 else 1)
    min_end=vel*10
    ev=[]
    for s in range(slides):
        s0=o['t']+s*span
        if tick_d>0 and L>0:
            d=tick_d
            while d<L-min_end:
                p=d/L; tt=s0+(p if s%2==0 else 1-p)*span; ev.append((tt,p,'tick')); d+=tick_d
        if s<slides-1: ev.append((s0+span, 1.0 if s%2==0 else 0.0, 'repeat'))
    ev.sort()
    end=o['t']+span*slides; tt=max(o['t']+span*slides/2, end-36)
    k=(tt-o['t'])/span if span else 0; sp=int(k); f=k-sp
    tp=f if sp%2==0 else 1-f
    if sp>=slides: tp=1.0 if slides%2==1 else 0.0
    return path, ev, (tt,tp), span
def _ball(path, o, span, tt):
    """ball position at time tt"""
    if span<=0: return path[0][0]
    k=max(0.0,(tt-o['t'])/span); sp=int(k); f=k-sp
    if sp>=max(1,o['slides']): sp=o['slides']-1; f=1.0
    p=f if sp%2==0 else 1-f
    return _path_at(path, p*path[2])
FOLLOW = 2.4
# ---- from note-harvest.py (unchanged but for the module prefix) ----
SCREEN_X, SCREEN_Y = (-170.7, 682.7), (-48.0, 432.0)
FEAT_V, OUT_V = 'n3', 'o4'
SNAPS = (1, 2, 3, 4, 6, 8, 12, 16)
SNAP_TOL_MS = 3.0
BURST_MS = 150.0
RHYTHM_WIN = 8
HD_FADE_IN, HD_FADE_OUT = 0.4, 0.3
def mods_dict(mods, mod_settings):
    """play-history mods ("HRHD", "DTDA") + mod_settings ("DA(approach_rate=8.7) DT(speed_change=1.1)") -> {acronym: {setting: value}}"""
    out = {a: {} for a in re.findall(r'[A-Z]{2}', re.sub(r'\([^)]*\)', '', mods or '')) if a != 'NM'}
    for acr, body in re.findall(r'([A-Z]{2})\(([^)]*)\)', mod_settings or ''):
        d = out.setdefault(acr, {})
        for kv in body.split(','):
            if '=' not in kv: continue
            k, v = kv.split('=', 1); v = v.strip()
            d[k.strip()] = True if v in ('True', 'true') else False if v in ('False', 'false') else float(v) if re.fullmatch(r'-?[\d.]+', v) else v
    return out
def mod_flags(md):
    s = set(md)
    rate = 1.0
    for a, dflt in (('DT', 1.5), ('NC', 1.5), ('HT', 0.75), ('DC', 0.75)):
        if a in md: rate = float(md[a].get('speed_change', dflt))
    return dict(m_hd=int('HD' in s), m_hr=int('HR' in s), m_ez=int('EZ' in s), m_dt=int(bool(s & {'DT', 'NC'})), m_ht=int(bool(s & {'HT', 'DC'})),
                m_da=int('DA' in s), m_fl=int('FL' in s), rate=rate)
def prep(osu_text, md):
    mp = read_osu(osu_text)
    OD, AR, CS, rate, hr = apply_mods(mp, md)
    scale = (1.0 - 0.7 * (CS - 5) / 5) / 2; radius = 64 * scale
    preempt = 1200 + 600 * (5 - AR) / 5 if AR < 5 else 1200 - 750 * (AR - 5) / 5
    objs = [dict(o) for o in mp['objs']]
    if hr:
        for o in objs:
            o['y'] = 384 - o['y']
            if 'endpos' in o: o['endpos'] = (o['endpos'][0], 384 - o['endpos'][1])
            if 'cpts' in o: o['cpts'] = [(a, 384 - b) for a, b in o['cpts']]
    _stack(objs, preempt, mp['SL'], scale, mp['ver'])
    for o in objs:
        if 'cpts' in o: dx, dy = o['sx'] - o['x'], o['sy'] - o['y']; o['cpts'] = [(a + dx, b + dy) for a, b in o['cpts']]
    for i, o in enumerate(objs): o['idx'] = i
    targets = [o for o in objs if o['kind'] in ('circle', 'slider')]
    return dict(mp=mp, OD=OD, AR=AR, CS=CS, rate=rate, hr=hr, scale=scale, radius=radius, preempt=preempt, objs=objs, targets=targets)
def timing_points(osu_text):
    sec = None; out = []
    for line in osu_text.splitlines():
        line = line.strip()
        if line.startswith('['): sec = line[1:-1]; continue
        if sec == 'TimingPoints' and line and not line.startswith('//'):
            p = line.split(',')
            try:
                if len(p) >= 2 and (len(p) <= 6 or p[6].strip() == '1') and float(p[1]) > 0: out.append((float(p[0]), float(p[1])))
            except ValueError: pass
    out.sort()
    return out
def ar_from_preempt(p):
    return 5 - (p - 1200) / 600 * 5 if p > 1200 else 5 + (1200 - p) / 750 * 5
def stream_runs(targets, rate, radius):
    """the same runs stream_notes marks, with their first and last index"""
    n = len(targets); diam = 2 * radius; runs = []; i = 0
    while i < n:
        j = i
        while j + 1 < n and (targets[j + 1]['t'] - targets[j]['t']) / rate <= STREAM_MS and _step(targets, j + 1) <= STREAM_MAX_W * diam: j += 1
        if j - i + 1 >= STREAM_MIN and not _jump_pattern(targets, i, j, diam): runs.append((i, j))
        i = j + 1
    return runs
def _heading(a, b): return math.atan2(b[1] - a[1], b[0] - a[0])
def _wrap(d):
    while d > math.pi: d -= 2 * math.pi
    while d < -math.pi: d += 2 * math.pi
    return d
def slider_shape(o, tick_rate, ver):
    path, ev, _, span = slider_events(o, tick_rate, ver)
    poly, cum, L = path
    tot = 0.0; sharp = 0.0; last = None; acc = 0.0; seg_start = poly[0] if poly else (0, 0)
    for k in range(1, len(poly)):   # headings over steps of at least 4 px, so curve sampling noise doesn't count as turning
        acc += math.hypot(poly[k][0] - poly[k - 1][0], poly[k][1] - poly[k - 1][1])
        if acc < 4 and k < len(poly) - 1: continue
        h = _heading(seg_start, poly[k]); seg_start = poly[k]; acc = 0.0
        if last is not None:
            d = abs(_wrap(h - last)); tot += d; sharp = max(sharp, d)
        last = h
    ticks = sum(1 for e in ev if e[2] == 'tick')
    return dict(L=L, ticks=ticks, repeats=max(1, o['slides']) - 1, span=span, curve=math.degrees(tot), sharp=math.degrees(sharp))
def r3(x, n=3): return None if x is None else round(x, n)
def note_features(osu_text, md, map_key, lz=None, P=None):   # patched: one prepared map
    """rows for one map + mods version. map_key = (beatmap_id, canon mods, canon settings, map_hash). lz = lznotes JSON or None."""
    P = P or prep(osu_text, md); objs, targets = P['objs'], P['targets']
    rate, radius, preempt, scale = P['rate'], P['radius'], P['preempt'], P['scale']; diam = 2 * radius
    mp = P['mp']; fl = mod_flags(md); hd = fl['m_hd'] == 1
    tps = timing_points(osu_text); tp_t = [x[0] for x in tps]
    # lazer's real-time OD: hit window of 300 scaled by rate -> OD
    od_eff = (80 - (80 - 6 * P['OD']) / rate) / 6
    ar_eff = ar_from_preempt(preempt / rate)
    base = dict(beatmap_id=int(map_key[0]), mods=map_key[1], mod_settings=map_key[2], map_hash=map_key[3][:16], fv=FEAT_V,
                rate=rate, ar_eff=r3(ar_eff), cs_eff=r3(P['CS']), od_eff=r3(od_eff), radius_px=r3(radius), **{k: v for k, v in fl.items() if k != 'rate'})
    n = len(targets)
    in_stream = stream_notes(targets, rate, radius)
    runs = stream_runs(targets, rate, radius)
    assert [any(a <= k <= b for a, b in runs) for k in range(n)] == in_stream, 'stream runs differ from replay-ur.py'
    run_of = {}
    for a, b in runs:
        for k in range(a, b + 1): run_of[k] = (a, b)
    # strains: the formula of replay-ur.py note_buckets, kept as numbers (buckets checked against note_buckets below)
    A = S = 0.0; aim = []; tap = []; prevo = None
    for o in targets:
        if prevo is not None:
            dt = max(25.0, (o['t'] - prevo['t']) / rate)
            if prevo['kind'] == 'slider' and 'endpos' in prevo:
                px, py = prevo['endpos']; dt2 = max(25.0, (o['t'] - prevo.get('end', prevo['t'])) / rate)
            else: px, py = prevo['sx'], prevo['sy']; dt2 = dt
            dist = math.hypot(o['sx'] - px, o['sy'] - py) / radius
            A = A * 0.15 ** (dt / 1000) + dist / (dt2 / 1000) / 100
            S = S * 0.3 ** (dt / 1000) + 1000 / dt / 10
        aim.append(A); tap.append(S); prevo = o
    bk = note_buckets(targets, rate, radius)
    assert all(sum(aim[k] > e for e in AIM_EDGES) * 4 + sum(tap[k] > e for e in TAP_EDGES) == bk[k] for k in range(n)), 'strain buckets differ'
    # lazer per-object values: lznotes object di <-> beatmap object di+1 (lazer skips the first object)
    lzv = {}
    if lz and not lz.get('error'):
        names = lz['skills']; col = {'Aim': 'lz_aim', 'AimNoSliders': 'lz_aim_nosl', 'Speed': 'lz_speed', 'Reading': 'lz_reading'}
        L = lz['objects']
        if len(L) == len(objs) - 1 and all(abs(L[i]['t'] - objs[i + 1]['t']) <= 1 for i in range(len(L))):
            for i, x in enumerate(L):
                lzv[i + 1] = {col[nm]: (None if x['d'][j] is None else round(x['d'][j], 2)) for j, nm in enumerate(names) if nm in col}
        else: lzv = None   # objects don't line up: leave blank rather than guess
    times_t = [o['t'] for o in targets]
    # slider leniency (n3): the latest moment you can leave a slider and still get its full score is its last judged point
    # (lazer judges the tail a little before the end; ticks / repeats must be held too), and you only need to be inside the
    # follow circle (FOLLOW x radius) there, not on the ball. leave_* = the move into the next note measured from there.
    leave = {}
    for k, o in enumerate(targets):
        if o['kind'] != 'slider': continue
        path, ev, (tail_t, _), span = slider_events(o, mp['TR'], mp['ver'])
        lt = max([tail_t] + [e[0] for e in ev])
        leave[k] = (lt, _ball(path, o, span, lt))
    # broken slider ends (2026-11-18): the move out of a slider normally starts at its end. Two gimmick cases where the game never
    # asks you to be there: (a) the next note comes before you could leave the slider with full score -> you leave at the head
    # (start = the head, at its hit time); (b) the slider's end is off the screen by more than the follow circle (e.g. zero-length 'aspire' sliders ending
    # 30,000 px away) -> start = where you can leave it with full score (the ball at the lenient leave time); (c) the next note comes
    # after that point but no later than the slider's end -> same start as (b). Only these moves change.
    brk = {}; fr = FOLLOW * radius   # the follow circle lets the cursor stay up to fr from the ball
    for k, o in enumerate(targets[:-1]):
        if o['kind'] != 'slider' or k not in leave: continue
        lt, (bx, by) = leave[k]; ex, ey = _end_xy(o)
        if targets[k + 1]['t'] <= lt: brk[k] = (o['sx'], o['sy'], o['t'], 'a')
        elif targets[k + 1]['t'] <= o.get('end', o['t']): brk[k] = (bx, by, lt, 'c')   # next note at or before the end: you leave at the lenient point
        elif not (SCREEN_X[0] - fr <= ex <= SCREEN_X[1] + fr and SCREEN_Y[0] - fr <= ey <= SCREEN_Y[1] + fr): brk[k] = (bx, by, lt, 'b')
    def start_xy(j): return brk[j][:2] if j in brk else _end_xy(targets[j])
    # gap from the previous note on a 1/48-beat grid (covers 1/3 1/4 1/6 1/8 1/12 1/16): 12 = 1/4 beat, 16 = 1/3 beat
    g48 = [None] * n
    for k in range(1, n):
        jj = bisect.bisect_right(tp_t, targets[k]['t']) - 1
        bl = tps[max(0, jj)][1] if tps else 500.0
        g48[k] = int(min(9999, round((targets[k]['t'] - targets[k - 1]['t']) / bl * 48))) if bl > 0 else None   # long pauses capped
    kind48 = lambda g: None if g is None or g > 48 else ('s' if g % 3 == 0 else 't' if g % 4 == 0 else None)   # straight / triplet gap
    burst = [0] * n; b0 = 0
    for k in range(n):
        if k == 0 or (targets[k]['t'] - targets[k - 1]['t']) / rate > BURST_MS: b0 = k
        burst[k] = b0
    rows = []; tix = {o['idx']: k for k, o in enumerate(targets)}; on_lo = 0; on_t = float('-inf')
    prev_speed = None; prev_turn = None
    for o in objs:
        i = o['idx']; t = o['t']
        r = dict(base, note_idx=i, obj_type={'circle': 0, 'slider': 1, 'spinner': 2}.get(o['kind'], 3), t_map_ms=int(round(t)), t_real_ms=int(round(t / rate)))
        if lzv: r.update(lzv.get(i, {}))
        k = tix.get(i)
        if k is None: rows.append(r); continue   # spinner: keys, time and mod tags only
        prev = targets[k - 1] if k > 0 else None; nxt = targets[k + 1] if k + 1 < n else None
        gap_prev = (t - prev['t']) / rate if prev else None
        gap_next = (nxt['t'] - t) / rate if nxt else None
        # aim
        if prev:
            jp = _step(targets, k); move = (t - prev.get('end', prev['t'])) / rate
            if k - 1 in brk:
                sx0, sy0, st0, _ = brk[k - 1]; jp = math.hypot(o['sx'] - sx0, o['sy'] - sy0); move = (t - st0) / rate
            spd = (jp / radius) / (max(25.0, move) / 1000)
            r.update(jump_r=r3(jp / radius), move_ms=r3(move, 1), speed_rps=r3(spd, 2),
                     speed_ratio=r3(spd / prev_speed) if prev_speed and prev_speed >= 0.5 and spd >= 0.5 else None)
            fix = (k - 1 in brk) or (k - 2 in brk)
            if k >= 2 and (math.hypot(prev['sx'] - start_xy(k - 2)[0], prev['sy'] - start_xy(k - 2)[1]) if fix else _step(targets, k - 1)) >= 0.5 * radius and jp >= 0.5 * radius:
                ex, ey = start_xy(k - 2); ax, ay = prev['sx'] - ex, prev['sy'] - ey
                ex, ey = start_xy(k - 1); bx, by = o['sx'] - ex, o['sy'] - ey
                if fix:
                    nn = math.hypot(ax, ay) * math.hypot(bx, by)
                    ang = math.degrees(math.acos(max(-1.0, min(1.0, (ax * bx + ay * by) / nn)))) if nn else None
                else: ang = _turn(targets, k - 1)
                cross = ax * by - ay * bx
                # sign in screen coordinates (y down): + = turning clockwise on screen
                r.update(angle_prev=r3(ang, 1), turn_signed=r3(math.copysign(ang, cross) if ang is not None else None, 1))
            if k - 1 in brk and brk[k - 1][3] == 'a': r.update(leave_r=r['jump_r'], leave_ms=r['move_ms'])   # can't wait for the lenient point
            elif k - 1 in leave:
                lt, (bx, by) = leave[k - 1]
                D = math.hypot(o['sx'] - bx, o['sy'] - by)
                r.update(leave_r=r3(max(0.0, D - (FOLLOW - 1) * radius) / radius), leave_ms=r3((t - lt) / rate, 1))
            else: r.update(leave_r=r['jump_r'], leave_ms=r['move_ms'])
            prev_speed = spd
        r.update(aim_strain=r3(aim[k]), tap_strain=r3(tap[k]),
                 gap_prev_ms=r3(gap_prev, 1), gap_next_ms=r3(gap_next, 1))
        # tapping: notes in the last 1 s / 5 s of real time (this one included)
        lo1 = bisect.bisect_left(times_t, t - 1000 * rate); lo5 = bisect.bisect_left(times_t, t - 5000 * rate)
        r.update(taps_1s=k - lo1 + 1, taps_5s=k - lo5 + 1)
        # streams
        r['in_stream'] = int(in_stream[k])
        if in_stream[k]:
            a, b = run_of[k]
            if k > a:
                sp = _step(targets, k) / diam
                if k - 1 > a: r['spacing_change_d'] = r3(sp - _step(targets, k - 1) / diam)
            ref = k if k > a else (k + 1 if k + 1 <= b else k)   # first note of a run takes the class of the next step (as stream_hist)
            r['spaced'] = int(ref > 0 and _step(targets, ref) >= SPACED_TOUCH * diam)
        # sliders
        if o['kind'] == 'slider':
            sh = slider_shape(o, mp['TR'], mp['ver'])
            r.update(sl_len_px=r3(sh['L'], 1), sl_len_r=r3(sh['L'] / radius), sl_vel_rps=r3(o['vel'] * 1000 * rate / radius, 2),
                     sl_dur_ms=r3(sh['span'] * max(1, o['slides']) / rate, 1), sl_ticks=sh['ticks'], sl_repeats=sh['repeats'],
                     sl_curve_deg=r3(sh['curve'], 1), sl_reverse=int(sh['repeats'] > 0 or sh['sharp'] >= 150))
        # reading: other objects already on screen when this note is hit (appeared, not yet finished), in map time
        on = 0
        if t < on_t: on_lo = 0   # times running backwards (a damaged file): start from the front again
        on_t = t
        while on_lo < len(objs) and objs[on_lo].get('end', objs[on_lo]['t']) < t and objs[on_lo]['t'] - preempt <= t: on_lo += 1   # patched: objects at the front that have ended can never be on screen again, so the scan no longer starts at the first object of the map for every note
        for qi in range(on_lo, len(objs)):
            q = objs[qi]
            if q is o or q['kind'] == 'spinner': continue
            if q['t'] - preempt > t: break
            if q.get('end', q['t']) >= t: on += 1
        r['on_screen'] = on
        if prev: r['overlap_prev'] = r3(max(0.0, 1 - math.hypot(o['sx'] - prev['sx'], o['sy'] - prev['sy']) / diam))
        if nxt: r['overlap_next'] = r3(max(0.0, 1 - math.hypot(o['sx'] - nxt['sx'], o['sy'] - nxt['sy']) / diam))
        r['stack_depth'] = int(round(abs(o['sx'] - o['x']) / (6.4 * scale))) if scale else 0
        # visibility (real ms). HD: lazer fades a note in over 40% of its approach time, then out over the next 30%, so it is
        # gone for the last 30% before its hit; the very first object keeps normal visibility (lazer's increased first-object visibility).
        pre_r = preempt / rate; hd_here = hd and i != 0
        invis = HD_FADE_OUT * pre_r if hd_here else 0.0
        r['vis_ms'] = r3(pre_r, 1)
        if gap_prev is not None:
            r['gone_before_move'] = int(hd_here and gap_prev <= invis)
            r['invis_share'] = r3(min(invis, gap_prev) / gap_prev) if gap_prev > 0 else None
        # rhythm
        j = bisect.bisect_right(tp_t, t) - 1
        if tps:
            t0, bl = tps[max(0, j)]
            ph = (t - t0) / bl
            div = next((d for d in SNAPS if abs(ph * d - round(ph * d)) * bl / d <= SNAP_TOL_MS), 0)
            r['snap_div'] = div; r['offbeat'] = int(div not in (1, 2))
        if gap_prev and k >= 2:
            gpp = (prev['t'] - targets[k - 2]['t']) / rate
            if gpp > 0: r['gap_ratio'] = r3(gap_prev / gpp)
        # rhythm and finger patterns (n2)
        r['gap_48'] = g48[k]
        win = [g48[q] for q in range(max(1, k - RHYTHM_WIN + 1), k + 1)]
        if win:
            r['rhythm_variety'] = len(set(win))
            ks = {kind48(g) for g in win}
            r['poly_mix'] = int('s' in ks and 't' in ks)
        b = burst[k]
        if b > 0: r['rest_before_ms'] = r3((targets[b]['t'] - targets[b - 1]['t']) / rate, 1)
        rows.append(r)
    return rows
SL_V = 'c1'
FOLLOW_R = 2.4   # the follow circle once a slider is being tracked, in radii
def slider_checkpoints(osu_text, md, key, P=None):
    """one row per slider: checkpoints (head, ticks/repeats, lenient tail) as distance between consecutive ball positions (radii)
    and real time between them (s). note_idx = the object's index counting spinners too, as in the features and outcome files."""
    P = P or prep(osu_text, md); mp = P['mp']; r = P['radius']; rate = P['rate']; out = []
    for k, o in enumerate(P['targets']):
        if o['kind'] != 'slider': continue
        path, ev, (tail_t, _), span = slider_events(o, mp['TR'], mp['ver'])
        slides = max(1, o['slides']); dur = span * slides / rate / 1000.0
        cps = [(o['t'], (o['sx'], o['sy']))] + [(t, _ball(path, o, span, t)) for t, p_, kind in ev] + [(tail_t, _ball(path, o, span, tail_t))]
        d = [math.hypot(b[0] - a[0], b[1] - a[1]) / r for (t0, a), (t1, b) in zip(cps, cps[1:])]
        dt = [max(0.0, (t1 - t0) / rate / 1000.0) for (t0, a), (t1, b) in zip(cps, cps[1:])]
        bl = path[2] * slides / r
        # the least the cursor must do (iyc 2026-12-01 08:42): starting on the head, at each checkpoint in turn the cursor moves only if the ball is outside the follow
        # circle, and then only to its edge. lz_d_r = that travel per checkpoint (radii); the last one is the tail's.
        cx, cy = cps[0][1]; lz = []
        for (t0, a), (t1, b) in zip(cps, cps[1:]):
            dd = math.hypot(b[0] - cx, b[1] - cy) / r; mv = max(0.0, dd - FOLLOW_R)
            if mv > 0: f = mv / dd; cx += (b[0] - cx) * f; cy += (b[1] - cy) * f
            lz.append(mv)
        out.append(dict(beatmap_id=int(key[0]), mods=key[1], mod_settings=key[2], map_hash=key[3], cv=SL_V, note_idx=o['idx'], n_check=len(cps) - 1,
                        ball_len_r=bl, ball_rps=bl / dur if dur > 0 else 0.0, seg_d_r=d, seg_dt_s=dt, lz_d_r=lz, dur_s=dur))
    return out
POS_V = 'p1'
def note_positions(osu_text, md, key, P=None):
    P = P or prep(osu_text, md); mp = P['mp']; rate = P['rate']; pre = P['preempt']; out = []
    for k, o in enumerate(P['targets']):
        end = o['t']
        if o['kind'] == 'slider':
            path, ev, tail, span = slider_events(o, mp['TR'], mp['ver']); end = o['t'] + span * max(1, o['slides'])
        out.append(dict(beatmap_id=int(key[0]), mods=key[1], mod_settings=key[2], map_hash=key[3], pv=POS_V, note_idx=o['idx'],
                        x_px=o['sx'], y_px=o['sy'], t_real_ms=o['t'] / rate, appear_real_ms=(o['t'] - pre) / rate, end_real_ms=end / rate))
    return out
F_FIELDS = ['beatmap_id', 'mods', 'mod_settings', 'map_hash', 'fv', 'note_idx', 'obj_type', 't_map_ms', 't_real_ms', 'm_hd', 'm_hr', 'm_ez', 'm_dt', 'm_ht', 'm_da', 'm_fl', 'rate', 'ar_eff', 'cs_eff', 'od_eff', 'radius_px', 'jump_r', 'move_ms', 'leave_r', 'leave_ms', 'speed_rps', 'angle_prev', 'turn_signed', 'speed_ratio', 'aim_strain', 'gap_prev_ms', 'gap_next_ms', 'taps_1s', 'taps_5s', 'tap_strain', 'in_stream', 'spacing_change_d', 'spaced', 'sl_len_px', 'sl_len_r', 'sl_vel_rps', 'sl_dur_ms', 'sl_ticks', 'sl_repeats', 'sl_curve_deg', 'sl_reverse', 'on_screen', 'overlap_prev', 'overlap_next', 'stack_depth', 'vis_ms', 'gone_before_move', 'invis_share', 'snap_div', 'gap_ratio', 'offbeat', 'gap_48', 'rhythm_variety', 'poly_mix', 'rest_before_ms', 'lz_aim', 'lz_aim_nosl', 'lz_speed', 'lz_reading']
# ---- the front: one map and one mod combination in, the map's notes out (written 2026-11-29 for the oO!ps core) ----
MAP_FORMAT_VERSION = 1
KEY_SETTINGS = {'DT': ['speed_change'], 'HT': ['speed_change'], 'DA': ['approach_rate', 'circle_size', 'overall_difficulty']}   # the settings the model reads; nothing else belongs in a map's key
KEY_DEFAULTS = {'DT': {'speed_change': 1.5}, 'HT': {'speed_change': 0.75}}   # a setting at its default says nothing, so it is left out of the key
MAP_MOD_ORDER = ["EZ", "HD", "HR", "DT", "HT", "FL", "DA"]   # the mods the model reads, in the key's order (replaces the copied list above: nothing reads TC, so it is not a key mod; iyc 2026-11-29: tag it like a fun mod)
def _num(v):
    """a setting's value as the key writes it: at most four decimals, no trailing zeros ('1.50' and 1.5 are both '1.5')"""
    try: x = float(v)
    except (TypeError, ValueError): raise ValueError('bad_mods: the setting value %r is not a number' % (v,))
    if x != x or abs(x) == float('inf'): raise ValueError('bad_mods: the setting value %r is not a number' % (v,))
    n = ('%.4f' % x).rstrip('0').rstrip('.'); return '0' if n == '-0' else n
def canon_settings(mods, ms):
    """the settings part of the map-and-mods key: only settings the model reads (KEY_SETTINGS), of mods in the key, numbers written one way, defaults left out, in a fixed
    order (replaces the copied definition above)"""
    keep = set(re.findall(r"[A-Z]{2}", canon_mods(mods))); out = []
    for a, body in re.findall(r"([A-Z]{2})\(([^)]*)\)", ms or ""):
        a = MOD_ALIAS.get(a, a); kv = []
        if a not in keep: continue
        for p in body.split(','):
            k, _, v = p.partition('='); k = k.strip()
            if k in KEY_SETTINGS.get(a, ()):
                n = _num(v.strip())
                if float(n) != KEY_DEFAULTS.get(a, {}).get(k): kv.append(k + '=' + n)
        if kv: out.append(a + '(' + ','.join(sorted(kv)) + ')')
    return " ".join(sorted(out))
def mods_text(mods, mod_settings=''):
    """Mods as the calls take them -> (mods text, settings text). Two forms are accepted: the text form ('HDDT' with 'DT(speed_change=1.3)'), or lazer's own form, a list of
    acronyms or of {'acronym': 'DT', 'settings': {'speed_change': 1.3}}. Anything else (lower case, separators, other types) raises ValueError('bad_mods: ...'), because a
    mods text that is silently read as no mod would score the wrong map."""
    if isinstance(mods, (list, tuple)):
        ac = []; st = []
        for m in mods:
            if isinstance(m, str): a, s = m, {}
            elif isinstance(m, dict) and isinstance(m.get('acronym'), str): a, s = m['acronym'], m.get('settings') or {}
            else: raise ValueError('bad_mods: a list of mods holds acronyms or {acronym, settings} records; got %r' % (m,))
            ac.append(a)
            if s: st.append(a + '(' + ','.join('%s=%s' % (k, v) for k, v in s.items()) + ')')
        mods, mod_settings = ''.join(ac) or 'NM', ' '.join(st)
    if mods in ('', None): mods = 'NM'
    if not isinstance(mods, str) or not isinstance(mod_settings or '', str) or not re.fullmatch(r'NM|(?:[A-Z][A-Z0-9]{1,2})+', mods): raise ValueError('bad_mods: mods are upper-case acronyms run together ("HDDT"), "NM", or a list; got %r' % (mods,))
    return mods, mod_settings or ''
def map_key(osu_bytes, mods, mod_settings=''):
    """The canonical map-and-mods key: (sha256 of the .osu file's bytes, the mods that change the map in fixed order, their settings). mods: text or list (mods_text)."""
    mods, mod_settings = mods_text(mods, mod_settings)
    import hashlib
    return (hashlib.sha256(osu_bytes).hexdigest(), canon_mods(mods), canon_settings(mods, mod_settings))
def map_notes(osu_bytes, mods='NM', mod_settings=''):
    """One beatmap under one mod combination, measured note by note. In: the .osu file's bytes, the mods ('HDDT') and their settings ('DT(speed_change=1.4)') as played or
    as the key has them. Out: {'format_version', 'key': (map sha256, mods, settings), 'map': {rate, od, ar, cs, radius_px, notes, sliders}, 'notes': [one record per object of
    the map (spinners too; obj_type says which), named fields]}. A slider's record also carries its checkpoints. Reads no file, keeps nothing between calls. Nothing here depends on a play or a player."""
    key = map_key(osu_bytes, mods, mod_settings); text = osu_bytes.decode('utf-8-sig', errors='replace').replace('\r\n', '\n').replace('\r', '\n'); md = mods_dict(key[1], key[2]); k4 = (0, key[1], key[2], key[0])
    global _EVENTS; _EVENTS = {}; P = prep(text, md)
    try: feats = note_features(text, md, k4, None, P); pos = {r['note_idx']: r for r in note_positions(text, md, k4, P)}; sl = {r['note_idx']: r for r in slider_checkpoints(text, md, k4, P)}
    finally: _EVENTS = None
    drop = ('beatmap_id', 'mods', 'mod_settings', 'map_hash', 'fv'); notes = []
    for r in feats:
        x = {k: r.get(k) for k in F_FIELDS if k not in drop and not k.startswith('lz_')}; p = pos.get(r['note_idx']) or {}; x.update(x_px=p.get('x_px'), y_px=p.get('y_px'), t_exact_real_ms=p.get('t_real_ms'), appear_real_ms=p.get('appear_real_ms'), end_real_ms=p.get('end_real_ms'))   # a spinner has no position
        s = sl.get(r['note_idx'])
        if s: x.update(n_check=s['n_check'], ball_len_r=s['ball_len_r'], ball_rps=s['ball_rps'], seg_d_r=s['seg_d_r'], seg_dt_s=s['seg_dt_s'], lz_d_r=s['lz_d_r'], dur_s=s['dur_s'])
        notes.append(x)
    f0 = feats[0] if feats else {}
    return dict(format_version=MAP_FORMAT_VERSION, key=key, map=dict(rate=f0.get('rate'), od_eff=f0.get('od_eff'), ar_eff=f0.get('ar_eff'), cs_eff=f0.get('cs_eff'), radius_px=f0.get('radius_px'), notes=len(notes), sliders=len(sl)), notes=notes)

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
map_notes = _one_at_a_time(map_notes)
# Promised to the app's Play inspector (core 1.0.6): prep, slider_events, mods_dict and ball keep their names, arguments and results across versions.
ball = _ball   # the public name; _ball stays for older app code
