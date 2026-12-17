"""core/judge.py - oO!ps scoring core, part 1: one play judged by lazer's rules.

    judge_play(osr_bytes, osu_bytes) -> {'format_version', 'header': {...}, 'notes': [...]}

Standard library only. No paths, no player id, no date limits, no tables. Made by build_judge.py from the judging code of replay-ur.py and note-harvest.py (their
definitions copied unchanged) plus the front at the end; checked play for play against the stored note outcomes (test_judge.py).
Known: unstable_rate() hands three values to slider_breaks() through module globals (_W50, _PREEMPT, _HEAD_T). They are set anew at the start of every
call, so one call cannot leak into the next; a lock at the end of this file lets only one call run at a time, so threads are safe. Parts of the old per-play metrics (v8 and what it calls) are
carried along because unstable_rate() runs them; they are not part of the output."""
import struct, lzma, json, math, statistics, re, bisect, collections
import game_rules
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
AUTO_MODS={'RX','AP','AT','CN'}
FUN_MODS={'TR','WG','SI','GR','DF','WU','WD','BR','AD','MU','NS','MG','RP','AS','FR','BU','SY','DP','BM'}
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
def _uleb(b,i):
    r=s=0
    while True:
        x=b[i]; i+=1; r|=(x&0x7f)<<s; s+=7
        if not x&0x80: return r,i
def _str(b,i):
    if b[i]==0: return None,i+1
    n,i=_uleb(b,i+1); return b[i:i+n].decode('utf-8','replace'),i+n
def read_osr(b):
    i=1; ver,=struct.unpack_from('<i',b,i); i+=4
    md5,i=_str(b,i); player,i=_str(b,i); _,i=_str(b,i)
    n300,n100,n50,_,_,miss=struct.unpack_from('<6H',b,i); i+=12
    i+=4+2+1; mods,=struct.unpack_from('<i',b,i); i+=4
    _,i=_str(b,i); i+=8
    ln,=struct.unpack_from('<i',b,i); i+=4; frames=lzma.decompress(b[i:i+ln]).decode(); i+=ln; i+=8
    extra=None
    if i+4<=len(b):
        el,=struct.unpack_from('<i',b,i)
        try: extra=json.loads(lzma.decompress(b[i+4:i+4+el]))
        except Exception: extra=None
    return dict(player=player,mode=b[0],mods=mods,n300=n300,n100=n100,n50=n50,miss=miss,frames=frames,extra=extra,version=ver)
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
def _mods(extra, legacy):
    m={}
    if extra and extra.get('mods'):
        for x in extra['mods']: m[x['acronym']]=x.get('settings',{}) or {}
    else:
        # 2026-11-22: every legacy mod bit is read (until now only EZ HR DT HT NC, so HD, FL, NF, RX on osu!stable replays were lost)
        for bit,a in ((1,'NF'),(2,'EZ'),(4,'TD'),(8,'HD'),(16,'HR'),(32,'SD'),(64,'DT'),(128,'RX'),(256,'HT'),(512,'NC'),(1024,'FL'),(2048,'AT'),(4096,'SO'),(8192,'AP'),(16384,'PF'),(1<<22,'CN'),(1<<23,'TP'),(1<<29,'SV2'),(1<<30,'MR')):
            if legacy&bit: m[a]={}
    return m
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
NEAR_WIDTHS = 2.0
TIMING_EXTRA = 150
def _cursor_at(tt, track_t, track_xy):
    if not track_t: return None
    i=bisect.bisect_left(track_t, tt)
    if i<=0: return track_xy[0]
    if i>=len(track_t): return track_xy[-1]
    t0,t1=track_t[i-1],track_t[i]; (x0,y0),(x1,y1)=track_xy[i-1],track_xy[i]
    f=0 if t1==t0 else (tt-t0)/(t1-t0)
    return (x0+(x1-x0)*f, y0+(y1-y0)*f)
def _miss_kind(T, targets, presses, track_t, track_xy, radius, w50):
    """kind letter and edge distance (px, aim misses only) for the missed note at time T"""
    k=next((i for i,o in enumerate(targets) if o['t']==T), None)
    if k is None: return ('u', None)
    o=targets[k]; ox,oy=o['sx'],o['sy']
    pts=[p for p in presses if abs(p[0]-T)<=w50]
    if pts:
        pt,px,py=min(pts, key=lambda p: abs(p[0]-T))
        d=math.hypot(px-ox,py-oy)
        if d<=radius: return ('u', None)
        edge=d-radius; near=edge<=NEAR_WIDTHS*2*radius
        over=False
        if k>0:   # overshoot: past the note along the jump from the previous note
            pv=targets[k-1]; vx,vy=ox-pv['sx'],oy-pv['sy']; L=math.hypot(vx,vy)
            if L>2*radius: over=((px-ox)*vx+(py-oy)*vy)/L>radius*0.5
        c='n' if near else 'f'
        return (c.upper() if over else c, edge)
    cur=_cursor_at(T, track_t, track_xy)
    on=cur is not None and math.hypot(cur[0]-ox,cur[1]-oy)<=radius*1.15
    wide=[p for p in presses if w50<abs(p[0]-T)<=w50+TIMING_EXTRA and math.hypot(p[1]-ox,p[2]-oy)<=radius*1.15]
    if wide: return ('t', None)
    if on: return ('d', None)
    return ('s', None)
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
def stream_hist(targets, in_stream, bk, missed_idx, reach, rate, radius):
    """v11 (2026-11-15): stream notes reached, split into spaced (S) and tight (T) and by note difficulty bucket, with the misses
    among them: "S3:40:2;T5:120:4" = 40 spaced notes in bucket 3, 2 missed. Spaced = a stream note whose centre is at least
    SPACED_TOUCH x the circle diameter from the previous stream note (map-features.js's rule); the first note of a run is
    counted with the run's second note's class. Used for note-level stream measures across every map, whatever its tags."""
    diam = 2 * radius; H = {}; n = len(targets)
    for k in range(n):
        if not in_stream[k] or targets[k]['t'] > reach: continue
        if k > 0 and in_stream[k - 1] and (targets[k]['t'] - targets[k - 1]['t']) / rate <= STREAM_MS: ref = k
        elif k + 1 < n and in_stream[k + 1]: ref = k + 1   # first note of a run: take the class of the step to the next note
        else: ref = k
        cls = 'S' if ref > 0 and _step(targets, ref) >= SPACED_TOUCH * diam else 'T'
        c = H.setdefault((cls, bk[k]), [0, 0]); c[0] += 1; c[1] += k in missed_idx
    return ';'.join('%s%d:%d:%d' % (c_, b, v[0], v[1]) for (c_, b), v in sorted(H.items()))
def _stream_miss_kind(k, targets, presses, radius):
    o=targets[k]; T=o['t']; ox,oy=o['sx'],o['sy']
    gaps=[targets[k]['t']-targets[k-1]['t']] if k>0 else []
    if k+1<len(targets): gaps.append(targets[k+1]['t']-targets[k]['t'])
    half=max(1.0,min(gaps)/2) if gaps else 50.0
    near=[p for p in presses if abs(p[0]-T)<=half]
    if not near: return ('m', None)
    pt,px,py=min(near, key=lambda p: abs(p[0]-T))
    a=targets[k-1] if k>0 else o; b=targets[k+1] if k+1<len(targets) else o
    vx,vy=b['sx']-a['sx'],b['sy']-a['sy']; L=math.hypot(vx,vy)
    ex,ey=px-ox,py-oy; edge=math.hypot(ex,ey)-radius
    if L<1: return ('w', edge)              # stacked stream: no direction to be ahead of or behind
    along=(ex*vx+ey*vy)/L; side=abs(ex*vy-ey*vx)/L
    if side>abs(along): return ('w', edge)
    return ('o' if along>0 else 'b', edge)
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
def _repeats(targets, missed_idx, cut_early=0.6, cut_late=0.6):
    """same 4-note pattern (rhythm + spacing) played in the first 60% and again in the last 40% of the map:
    notes and misses at its first vs its last appearance. Plain evenly spaced streams are skipped."""
    if len(targets)<20: return None
    t0,t1=targets[0]['t'],targets[-1]['t']; span=max(1,t1-t0)
    sig=[None]*len(targets)
    for i in range(4,len(targets)):
        w=[(round((targets[j]['t']-targets[j-1]['t'])/20), round(math.hypot(targets[j]['sx']-targets[j-1]['sx'],targets[j]['sy']-targets[j-1]['sy'])/30)) for j in range(i-3,i+1)]
        if len(set(w))<2: continue
        sig[i]=tuple(w)
    first={}; last={}
    for i,g in enumerate(sig):
        if g is None: continue
        f=(targets[i]['t']-t0)/span
        if f<cut_early and g not in first: first[g]=i
        if f>=cut_late: last[g]=i
    pairs=[(first[g],last[g]) for g in first if g in last]
    if not pairs: return None
    en=em=ln=lm=0
    for a,b in pairs:
        for k in range(a-3,a+1): en+=1; em+=k in missed_idx
        for k in range(b-3,b+1): ln+=1; lm+=k in missed_idx
    return '%d:%d:%d:%d'%(en,em,ln,lm)
def _tap_seconds(objs, presses, pkeys, used, rate, reach, finished):
    played=[o for o in objs if finished or o['t']<=reach]
    if not played or not presses: return None
    t0=played[0]['t']; t1=max(o.get('end',o['t']) for o in played)
    T=int(math.ceil((t1-t0)/rate/1000))+1
    A=[0]*T; B=[0]*T; nA=[0]*T; nB=[0]*T; n=0
    for i,(pt,_,_) in enumerate(presses):
        if pt<t0-150 or pt>t1+150: continue
        s=min(T-1,max(0,int((pt-t0)/rate//1000))); n+=1
        if pkeys[i]==1: A[s]+=1; nA[s]+=i in used
        else: B[s]+=1; nB[s]+=i in used
    return dict(A=A,B=B,nA=nA,nB=nB,n=n)
CM_PER_PX = (1440 * 0.8 / 384) / 640 * 2.54
HAND_WINDOW_MS = 60
def _movement(track_t, track_xy, presses, t0, t1, rate):
    """rmouse_cm = cursor path length from the first note to where the play ended (cm of hand movement); rpeak_hand_cm_s =
    fastest hand speed over HAND_WINDOW_MS; rpeak_press_1s = most key presses (either key, on a note or not) in any 1 s.
    Replay times are song time: divided by the rate (DT/HT) for real time."""
    if not track_t or len(track_t) < 2: return None
    lo, hi = t0 - 200, t1 + 200
    idx = [i for i, t in enumerate(track_t) if lo <= t <= hi]
    if len(idx) < 2: return None
    tt = [track_t[i] for i in idx]; xy = [track_xy[i] for i in idx]
    seg = [math.hypot(xy[k][0] - xy[k - 1][0], xy[k][1] - xy[k - 1][1]) for k in range(1, len(xy))]
    travel = sum(seg)
    cum = [0.0]
    for d in seg: cum.append(cum[-1] + d)
    win = HAND_WINDOW_MS * rate; j = 0; peak = 0.0
    for i in range(len(tt)):
        while j < len(tt) and tt[j] - tt[i] < win: j += 1
        if j >= len(tt): break
        dt_real = (tt[j] - tt[i]) / rate / 1000
        if dt_real > 0: peak = max(peak, (cum[j] - cum[i]) * CM_PER_PX / dt_real)
    pt = sorted(p[0] for p in presses if lo <= p[0] <= hi); k = 0; best = 0
    for i in range(len(pt)):
        while pt[i] - pt[k] >= 1000 * rate: k += 1
        best = max(best, i - k + 1)
    return dict(rmouse_cm=round(travel * CM_PER_PX, 1), rpeak_hand_cm_s=round(peak, 1), rpeak_press_1s=best)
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
def slider_events(o, tick_rate, ver):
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
            Lt=min(_TICK_MAX_LENGTH,L); td=min(tick_d,Lt); d=td   # lazer: ticks are placed along at most 100,000 px (max_length) and the tick distance is clamped to that length; progress = d / that length
            while d<=Lt and d<Lt-min_end:
                p=d/Lt; tt=s0+(p if s%2==0 else 1-p)*span; ev.append((tt,p,'tick')); d+=td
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
_TICK_MAX_LENGTH = 100000.0
_W50 = 150.0
_PREEMPT = 600.0
_HEAD_T = {}
def slider_breaks(objs_t, kt, kk, track_t, track_xy, radius, tick_rate, ver, hit_by, presses, pkeys, reach, log=None):
    """Each slider simulated like lazer's SliderInputManager (rewritten 2026-11-22 from lazer's source and checked against the
    counts lazer stores in every replay; before that the tail was checked at one moment and a head hit could not start
    tracking in the large follow area, which counted about a third too many breaks and a quarter too many dropped tails).
    Tracking = a valid key held and the cursor in the follow area (ball radius to start, 2.4x once tracking); before the
    slider starts the ball is at the head. After the head is hit only the key that hit it or a key pressed after that counts.
    The head hit: if the cursor is within 2.4 radii of the ball, tracking starts in the large area; ticks, repeats (and the
    tail) already passed are all hit if the cursor is within 2.4 radii of each of them, otherwise all missed.
    Nothing inside the slider is judged before the head is (hit; or missed: by an early press or a hit on a later object, at
    that press, otherwise when its 50 window runs out).
    Tick / repeat: judged at its time; not tracking = combo break (large tick miss). Tail: hit if tracking at any moment
    from 36 ms before the end; missed if still not tracking at the end. The tail can't break combo; counted as a dropped tail.
    Cause of a break: 'k' = no valid key held at that moment, 'a' = key held but cursor outside the follow area.
    log (dict, optional; peak-pp.py): filled with object index -> {"ticks": [[time, 1 hit / 0 missed], ...], "tail": 1 / 0 / None}."""
    out=dict(ticks=0, tick_miss=0, breaks=0, brk_key=0, brk_aim=0, tails=0, tail_miss=0, brk_pos=[])
    for ti,o in objs_t:
        if o['kind']!='slider' or o['t']>reach: continue
        path,ev,(tail_t,_),span=slider_events(o, tick_rate, ver)
        pi=hit_by.get(ti); hit_t=presses[pi][0] if pi is not None else None; hit_key=pkeys[pi] if pi is not None else None
        start=o['t']; end=start+span*max(1,o['slides'])
        head_done=hit_t if hit_t is not None else _HEAD_T.get(ti, start+_W50)
        def held(tt):
            i=bisect.bisect_right(kt,tt)-1
            return kk[i] if i>=0 else 0
        def key_start(key, tt):   # when the current press of this key began
            i=bisect.bisect_right(kt,tt)-1; bit=1 if key==1 else 2
            while i>0 and kk[i-1]&bit: i-=1
            return kt[i] if i>=0 else tt
        def valid(tt):
            h=held(tt)
            if not h: return False
            if hit_t is None or tt<hit_t: return True
            for key,bit in ((1,1),(2,2)):
                if h&bit and (key==hit_key or key_start(key,tt)>=hit_t): return True
            return False
        ticks=[tt for tt,p,kind in ev if tt<=reach]; has_tail=tail_t<=reach
        res=[None]*len(ticks); cause=[None]*len(ticks); tail=None; nx=0; nt=len(ticks)   # ticks are in time order and are judged in that order: nx = the first one not yet judged (so a slider costs time in proportion to its ticks, not their square)
        # a head that is hit sets tracking by itself, so nothing before the hit matters; a missed head: tracking runs from when the slider is on screen
        t_lo=hit_t if hit_t is not None else min(start-_PREEMPT, head_done-1); t_hi=max(end, head_done)+60
        i0=bisect.bisect_left(track_t,t_lo); i1=bisect.bisect_right(track_t,t_hi)
        pts=set(track_t[i0:i1]); pts.update(ticks); pts.update((end-36.0, end, head_done, t_hi))
        trk=False
        for tt in sorted(pts):
            c=_cursor_at(tt,track_t,track_xy)
            if c is None: continue
            bx,by=_ball(path,o,span,tt); d=math.hypot(c[0]-bx,c[1]-by); v=valid(tt)
            if hit_t is not None and tt==hit_t and d<=FOLLOW*radius:   # the head is hit now
                up=bisect.bisect_right(ticks,tt); passed=list(range(nx,up)) if up>nx else []; tail_passed=has_tail and tail is None and end<=tt; allin=True
                for tk in [ticks[k] for k in passed]+([end] if tail_passed else []):
                    px,py=_ball(path,o,span,tk)
                    if math.hypot(c[0]-px,c[1]-py)>FOLLOW*radius: allin=False; break
                for k in passed: res[k]=1 if allin else 0; cause[k]='a'
                if passed: nx=up
                if tail_passed: tail=1 if allin else 0
                trk=(allin or d<=radius) and v
            done=nx>=nt and (tail is not None or not has_tail) and tt>=head_done
            trk=(not done or tt<=end) and d<=(FOLLOW*radius if trk else radius) and v
            if tt<head_done: continue
            if nx<nt and ticks[nx]<=tt:
                up=bisect.bisect_right(ticks,tt)
                for k in range(nx,up): res[k]=1 if trk else 0; cause[k]='a' if v else 'k'
                nx=up
            if has_tail and tail is None and tt>=end-36.0 and nx>=nt:
                if trk: tail=1
                elif tt>=end: tail=0
        broke=False
        for k in range(len(ticks)):
            out['ticks']+=1
            if res[k] is None: res[k]=0; cause[k]='a'
            if not res[k]:
                out['tick_miss']+=1
                if not broke:
                    out['breaks']+=1; broke=True
                    out['brk_key' if cause[k]=='k' else 'brk_aim']+=1; out['brk_pos'].append(ticks[k])
        tl=None
        if has_tail:
            out['tails']+=1; tl=1 if tail else 0
            if not tl: out['tail_miss']+=1
        if log is not None: log[ti]={'ticks':[[round(ticks[k],1),res[k]] for k in range(len(ticks))],'tail':tl}
    return out
def _ur(e, rate):
    return round(statistics.pstdev(e)*10/rate,1) if len(e)>=10 else ''
def _me(e, rate):
    return round(statistics.fmean(e)/rate,1) if len(e)>=10 else ''
def _med(v):
    return statistics.median(v) if v else None
GAP_EDGES = (70, 80, 90, 100, 110, 120, 135, 150, 175, 200, 250)
JUMP_MIN_R = 3.0
EXTRA_NEAR = 1.0
def v8(targets, objs, presses, pkeys, prel, hit_by, used, missed_idx, in_stream, track_t, track_xy, kt, kk,
       radius, rate, wmiss, w50, tick_rate, ver, t_first, reach, finished):
    R={}
    hits=sorted(hit_by.items())
    # 1. technique: key alternation on consecutive hit stream notes, and key balance
    alt=n=0; k1=k1s=ns=0
    for a,(ti,pi) in enumerate(hits):
        k1+=pkeys[pi]==1
        if in_stream[ti]:
            ns+=1; k1s+=pkeys[pi]==1
            if a>0 and hits[a-1][0]==ti-1 and in_stream[ti-1]:
                n+=1; alt+=pkeys[pi]!=pkeys[hits[a-1][1]]
    R['r_alt']=round(100*alt/n,1) if n>=20 else ''
    # technique by rhythm (v9): for every hit note whose previous note was also hit, the tighter real-time gap to its neighbours
    # (same measure analyze-plays.js uses) and whether it was pressed with the other key. Stored as notes:alternated per
    # GAP_EDGES bucket; history-strain.py pools it per map and hands it to the map-based strain model.
    ab=[[0,0] for _ in range(len(GAP_EDGES)+1)]
    for a,(ti,pi) in enumerate(hits):
        if a==0 or hits[a-1][0]!=ti-1: continue
        gp=(targets[ti]['t']-targets[ti-1]['t'])/rate
        gn=(targets[ti+1]['t']-targets[ti]['t'])/rate if ti+1<len(targets) else float('inf')
        b=bisect.bisect_right(GAP_EDGES, min(gp,gn)); ab[b][0]+=1; ab[b][1]+=pkeys[pi]!=pkeys[hits[a-1][1]]
    R['r_altgap']=';'.join('%d:%d'%(x,y) for x,y in ab)
    R['r_k1']=round(100*k1/len(hits),1) if hits else ''
    R['r_k1_stream']=round(100*k1s/ns,1) if ns>=20 else ''
    # 2. aim offset at the hit, and 5/6 arrival + corrections, on jumps
    offs=[]; over=[]; side=[]; arrive=[]; ratios=[]; corr={'s':[0,0],'m':[0,0],'l':[0,0]}
    for ti,pi in hits:
        o=targets[ti]; pt,px,py=presses[pi]
        ex,ey=px-o['sx'],py-o['sy']; offs.append(math.hypot(ex,ey)/radius)
        if ti==0: continue
        sx,sy=_end_xy(targets[ti-1]); vx,vy=o['sx']-sx,o['sy']-sy; L=math.hypot(vx,vy)
        if L<JUMP_MIN_R*radius: continue
        ux,uy=vx/L,vy/L
        over.append((ex*ux+ey*uy)/radius); side.append(abs(ex*uy-ey*ux)/radius)
        # arrival: how long before the press the cursor got onto the circle and stayed there
        i=bisect.bisect_right(track_t,pt)-1; first_in=None
        while i>=0 and pt-track_t[i]<=600:
            cx,cy=track_xy[i]
            if math.hypot(cx-o['sx'],cy-o['sy'])<=radius: first_in=track_t[i]; i-=1
            else: break
        if first_in is not None: arrive.append((pt-first_in)/rate)
        # path from the previous note to this one: length vs straight line, and corrections near the note
        pp=hit_by.get(ti-1); t0=presses[pp][0] if pp is not None else targets[ti-1].get('end',targets[ti-1]['t'])
        if targets[ti-1]['kind']=='slider': t0=max(t0,targets[ti-1].get('end',t0))
        if pt-t0<=0: continue
        j0=bisect.bisect_left(track_t,t0); j1=bisect.bisect_right(track_t,pt)
        seg=track_xy[max(0,j0-1):j1]
        if len(seg)<3: continue
        plen=sum(math.hypot(seg[k][0]-seg[k-1][0],seg[k][1]-seg[k-1][1]) for k in range(1,len(seg)))
        ratios.append(plen/max(1.0,math.hypot(seg[-1][0]-seg[0][0],seg[-1][1]-seg[0][1])))
        # correction = the cursor moving back against the jump direction by > 1/4 radius while within 2 radii of the note
        rev=False; peak=None
        for (x,y) in seg:
            if math.hypot(x-o['sx'],y-o['sy'])>2*radius: peak=None; continue
            a=(x-sx)*ux+(y-sy)*uy
            if peak is None or a>peak: peak=a
            elif peak-a>0.25*radius: rev=True; break
        b='s' if L<5*radius else 'm' if L<8*radius else 'l'   # small < 2.5 circle widths, medium 2.5-4, large 4+
        corr[b][0]+=1; corr[b][1]+=rev
    R['r_off_pct']=round(100*_med(offs)) if len(offs)>=10 else ''
    R['r_over_pct']=round(100*statistics.fmean(over)) if len(over)>=10 else ''
    R['r_side_pct']=round(100*statistics.fmean(side)) if len(side)>=10 else ''
    R['r_jumps']=len(over)
    R['r_arrive_ms']=round(_med(arrive)) if len(arrive)>=10 else ''
    R['r_arrive_late']=round(100*sum(a<25 for a in arrive)/len(arrive),1) if len(arrive)>=10 else ''
    R['r_path_ratio']=round(_med(ratios),3) if len(ratios)>=10 else ''
    tot=sum(c[0] for c in corr.values())
    R['r_corr']=round(100*sum(c[1] for c in corr.values())/tot,1) if tot>=10 else ''
    R['r_corr_size']=';'.join('%d:%d'%(corr[b][0],corr[b][1]) for b in 'sml')
    # 3. timing by note type, and UR per tenth of the map
    span=max(1.0,targets[-1]['t']-t_first)
    es=[]; ej=[]; esl=[]; ec=[]; e10=[[] for _ in range(10)]
    for ti,pi in hits:
        o=targets[ti]; e=presses[pi][0]-o['t']
        e10[min(9,max(0,int((o['t']-t_first)/span*10)))].append(e)
        if in_stream[ti]: es.append(e)
        elif o['kind']=='slider': esl.append(e)
        elif ti>0 and _step(targets,ti)>=JUMP_MIN_R*radius: ej.append(e)
        else: ec.append(e)
    R.update(ur_stream=_ur(es,rate), me_stream=_me(es,rate), ur_jump=_ur(ej,rate), me_jump=_me(ej,rate),
             ur_slider=_ur(esl,rate), me_slider=_me(esl,rate), ur_other=_ur(ec,rate), me_other=_me(ec,rate),
             ur10=';'.join(str(_ur(e,rate)) for e in e10), me10=';'.join(str(_me(e,rate)) for e in e10))
    # 4. slider breaks
    # a finished play is checked to the end of its last object (reach is the last note's START, which would skip the last slider)
    sb=slider_breaks(list(enumerate(targets)), kt, kk, track_t, track_xy, radius, tick_rate, ver, hit_by, presses, pkeys, float('inf') if finished else reach)
    R.update(r_sb=sb['breaks'], r_sb_key=sb['brk_key'], r_sb_aim=sb['brk_aim'], r_ticks=sb['ticks'], r_tick_miss=sb['tick_miss'],
             r_tails=sb['tails'], r_tail_drop=sb['tail_miss'], r_sb_pos=';'.join('%.3f'%min(1,max(0,(x-t_first)/span)) for x in sb['brk_pos']))
    # extra: key hold length on hit circles (not sliders - those you hold on purpose), and whether it creeps up over the map
    holds=[]
    for ti,pi in hits:
        if targets[ti]['kind']!='circle' or prel[pi] is None: continue
        holds.append((presses[pi][0],(prel[pi]-presses[pi][0])/rate))
    hv=[h for _,h in holds]
    R['r_hold_ms']=round(_med(hv)) if len(hv)>=20 else ''
    if len(hv)>=60:
        q=len(hv)//3; R['r_hold_creep']=round(_med(hv[-q:])-_med(hv[:q]))
    else: R['r_hold_creep']=''
    # extra: presses that hit nothing, sorted by what they most likely were
    #   hold  = during a slider or spinner (re-gripping, the other key while holding) - not a mistake
    #   idle  = nowhere near a note (further than the miss window): before the first note, in breaks and long gaps, after
    #           the end - staying warm, not mashing
    #   rhythm= in a gap of 300+ ms between notes, roughly in the middle of it (both notes at least 35% of the gap away) -
    #           tapping along to keep the rhythm, not a mistake
    #   double= a mistake: within 150 ms of a press that hit a note (double tap / overtap / mash)
    #   stray = a mistake: within the 50-window + 150 ms of a note, not near a hitting press - a press meant for a note
    #           that didn't count (aimed off it, or too early / late)
    #   anything else near notes but outside those windows counts as idle
    bodies=[(o['t'],o.get('end',o['t'])) for o in objs if o['kind'] in ('slider','spinner')]
    times=[o['t'] for o in targets]
    hit_press_t=sorted(presses[pi][0] for _,pi in hits)
    cls={'hold':0,'idle':0,'rhythm':0,'double':0,'stray':0}
    for i,(pt,px,py) in enumerate(presses):
        if i in used or pt>reach+wmiss: continue
        if any(a<=pt<=b for a,b in bodies): cls['hold']+=1; continue
        j=bisect.bisect_left(times,pt); near=min([abs(pt-times[x]) for x in (j-1,j) if 0<=x<len(times)] or [1e9])
        if near>EXTRA_NEAR*wmiss: cls['idle']+=1; continue
        if 0<j<len(times):
            g=times[j]-times[j-1]
            if g>=300*rate and min(pt-times[j-1],times[j]-pt)>=0.35*g: cls['rhythm']+=1; continue
        j2=bisect.bisect_left(hit_press_t,pt); dh=min([abs(pt-hit_press_t[x]) for x in (j2-1,j2) if 0<=x<len(hit_press_t)] or [1e9])
        if dh<=150*rate: cls['double']+=1
        elif near<=w50+TIMING_EXTRA: cls['stray']+=1
        else: cls['idle']+=1
    R.update(r_x_hold=cls['hold'], r_x_idle=cls['idle'], r_x_rhythm=cls['rhythm'], r_x_double=cls['double'], r_x_stray=cls['stray'])
    return R
def unstable_rate(osr_bytes, osu_text, detail=False):
    """detail=True (peak-pp.py) adds "detail": every circle / slider head's judgement, slider ticks and tails, how far the
    play got and its mods - what lzpp needs to rebuild the live pp. Nothing else changes."""
    r=read_osr(osr_bytes); mp=read_osu(osu_text)
    mods=_mods(r['extra'], r['mods']); OD,AR,CS,rate,hr=apply_mods(mp,mods)
    w300, w100, w50 = game_rules.hit_windows_map(OD); wmiss=game_rules.MISS_WINDOW
    globals()['_W50']=w50   # for slider_breaks: when a missed slider head is judged
    scale=game_rules.circle_scale(CS); radius=game_rules.OBJECT_RADIUS*scale
    preempt=game_rules.preempt(AR)
    globals()['_PREEMPT']=preempt   # for slider_breaks: from when a slider is on screen
    objs=[dict(o) for o in mp['objs']]
    if hr:
        for o in objs:
            o['y']=384-o['y']
            if 'endpos' in o: o['endpos']=(o['endpos'][0],384-o['endpos'][1])
            if 'cpts' in o: o['cpts']=[(a,384-b) for a,b in o['cpts']]
    _stack(objs, preempt, mp['SL'], scale, mp['ver'])
    for o in objs:   # slider bodies move with the stack offset of their head
        if 'cpts' in o: dx,dy=o['sx']-o['x'],o['sy']-o['y']; o['cpts']=[(a+dx,b+dy) for a,b in o['cpts']]
    targets=[o for o in objs if o['kind'] in ('circle','slider')]
    # presses
    t=0; prev=0; presses=[]; pkeys=[]; track_t=[]; track_xy=[]; kt=[]; kk=[]; prel=[]; openp={}
    for fr in r['frames'].split(','):
        if not fr: continue
        w,x,y,z=fr.split('|'); w=int(float(w))
        if w==-12345: continue
        t+=w; z=int(float(z)); k=(1 if z&1 else 0)|(2 if z&2 else 0)
        if w>=0 or not track_t: track_t.append(t); track_xy.append((float(x),float(y)))
        new=k & ~prev; gone=prev & ~k
        for bit in (1,2):
            if gone&bit and bit in openp: prel[openp.pop(bit)]=t
        if new&1: openp[1]=len(presses); presses.append((t,float(x),float(y))); pkeys.append(1); prel.append(None)
        if new&2: openp[2]=len(presses); presses.append((t,float(x),float(y))); pkeys.append(2); prel.append(None)
        if kt and t==kt[-1]: kk[-1]=k
        elif not kt or t>kt[-1]: kt.append(t); kk.append(k)
        prev=k
    errs=[]; res={'300':0,'100':0,'50':0,'miss':0}; j=0; missed=[]
    judged=[False]*len(targets); used=set(); hit_by={}
    heads=[None]*len(targets)   # detail: [grade G/O/M/X, judged at (map ms)]
    lw=[math.floor(80-6*OD)-0.5, math.floor(140-8*OD)-0.5, math.floor(200-10*OD)-0.5]
    for pi,(pt,px,py) in enumerate(presses):
        while j<len(targets) and (judged[j] or pt>targets[j]['t']+w50):
            if not judged[j]: res['miss']+=1; judged[j]=True; missed.append(targets[j]['t']); heads[j]=['X',targets[j]['t']+w50]
            j+=1
        # candidates: unjudged objects whose window has opened, earliest under cursor wins
        k=j; hit=None
        while k<len(targets) and targets[k]['t']-wmiss<=pt:
            o=targets[k]
            if not judged[k] and math.hypot(px-o['sx'],py-o['sy'])<=radius: hit=k; break
            k+=1
        if hit is None: continue
        o=targets[hit]; dt=pt-o['t']
        if dt< -w50:
            if hit==j: res['miss']+=1; judged[hit]=True; missed.append(o['t']); heads[hit]=['X',pt]   # early press inside miss window, notelock-free
            continue
        for m in range(j,hit):          # pressing a later object misses earlier unjudged ones
            if not judged[m] and targets[m]['t']<o['t']: res['miss']+=1; judged[m]=True; missed.append(targets[m]['t']); heads[m]=['X',pt]
        errs.append(dt); judged[hit]=True; used.add(pi); hit_by[hit]=pi
        res['300' if abs(dt)<=w300 else '100' if abs(dt)<=w100 else '50']+=1
        if detail:   # osu!lazer's own windows (OsuHitWindows: floor(range) - 0.5), so great / ok / meh match what lazer saved
            heads[hit]=['G' if abs(dt)<=lw[0] else 'O' if abs(dt)<=lw[1] else 'M' if abs(dt)<=lw[2] else 'X',pt]
    # objects never judged: misses if the map was played to the end, otherwise where the play stopped (fail / quit)
    globals()['_HEAD_T']={k_:h_[1] for k_,h_ in enumerate(heads) if h_ is not None and h_[0]=='X'}   # for slider_breaks: when each missed head was judged
    t_first=targets[0]['t'] if targets else 0; t_last=targets[-1]['t'] if targets else 1
    last_press=presses[-1][0] if presses else t_first
    tail=[targets[k]['t'] for k in range(len(targets)) if not judged[k] and k>=j]
    res['miss']+=len(tail)
    finished=bool(r['frames']) and last_press>=t_last-2000
    if finished: missed+=tail
    else: missed+=[x for x in tail if x<=last_press]
    span=max(1.0,t_last-t_first); pos=lambda x: min(1.0,max(0.0,(x-t_first)/span))
    free=[p for i,p in enumerate(presses) if i not in used]   # presses that didn't hit anything
    in_stream=stream_notes(targets, rate, radius)
    byt0={}
    for i,o in enumerate(targets): byt0.setdefault(o['t'],[]).append(i)
    taken=set(); kinds=[]
    for T in sorted(missed):
        k=next((i for i in byt0.get(T,[]) if i not in taken), None)
        if k is not None: taken.add(k)
        if k is not None and in_stream[k]: kinds.append(_stream_miss_kind(k, targets, presses, radius))
        else: kinds.append(_miss_kind(T, targets, free, track_t, track_xy, radius, w50))
    # difficulty buckets x tenth of the map: notes reached and missed
    bk=note_buckets(targets, rate, radius)
    byt={}
    for i,o in enumerate(targets): byt.setdefault(o['t'],[]).append(i)
    missed_idx=set()
    for T in missed:
        for i in byt.get(T,[]):
            if i not in missed_idx: missed_idx.add(i); break
    reach=t_last if finished else last_press
    n_stream=sum(1 for i,o in enumerate(targets) if in_stream[i] and o['t']<=reach+w50)
    H={}
    for i,o in enumerate(targets):
        if o['t']>reach+w50: break
        key=(bk[i],min(9,int(pos(o['t'])*10))); c=H.setdefault(key,[0,0]); c[0]+=1; c[1]+=i in missed_idx
    diffhist=';'.join('%d.%d:%d:%d'%(b,t,c[0],c[1]) for (b,t),c in sorted(H.items()))
    reps=_repeats(targets, missed_idx) if finished else None
    try: shist=stream_hist(targets, in_stream, bk, missed_idx, reach+w50, rate, radius)
    except Exception: shist=''
    if detail:
        for k in range(len(targets)):
            if heads[k] is None and (finished or targets[k]['t']<=last_press): heads[k]=['X',targets[k]['t']+w50]
        for k,o in enumerate(targets):
            if heads[k] is not None: heads[k]=[heads[k][0],round(heads[k][1],1),o['t']]
        slog={}
        try: slider_breaks(list(enumerate(targets)), kt, kk, track_t, track_xy, radius, mp['TR'], mp['ver'], hit_by, presses, pkeys, float('inf') if finished else reach, log=slog)
        except Exception: slog=None
        dmods=[{'acronym':x['acronym'],'settings':x.get('settings') or {}} for x in ((r['extra'] or {}).get('mods') or [])] or [{'acronym':a} for a in mods]
        return dict(detail=dict(heads=heads, sliders=None if slog is None else {str(k):v for k,v in slog.items()}, reach=1e12 if finished else last_press,
                                finished=finished, mods=dmods, rate=rate), player=r['player'], user_id=(r['extra'] or {}).get('user_id'),
                    online_id=(r['extra'] or {}).get('online_id'), calc=res, replay=dict(great=r['n300'],ok=r['n100'],meh=r['n50'],miss=r['miss']))
    if len(errs)<10: return None
    try:
        x8=v8(targets, objs, presses, pkeys, prel, hit_by, used, missed_idx, in_stream, track_t, track_xy, kt, kk,
              radius, rate, wmiss, w50, mp['TR'], mp['ver'], t_first, reach, finished)
    except Exception as e:
        x8={'r_v8_err':repr(e)[:80]}
    mean=statistics.fmean(errs); sd=statistics.pstdev(errs)
    return dict(ur=round(sd*10/rate,1), mean_error_ms=round(mean/rate,1), hits=len(errs), rate=rate, od=round(OD,2),
                miss_pos=';'.join('%.3f'%pos(x) for x in sorted(missed)), end_pos=1.0 if finished else round(pos(last_press),3),
                miss_type=''.join(k for k,_ in kinds), miss_dist=';'.join('' if d is None else '%d'%round(d) for _,d in kinds),
                diffhist=diffhist, rep=reps or '', stream_notes=n_stream, stream_hist=shist, tapsec=_tap_seconds(objs, presses, pkeys, used, rate, reach, finished),
                rmove=_movement(track_t, track_xy, presses, t_first, reach, rate),
                notes10=';'.join(str(sum(1 for o in targets if min(9,int(pos(o['t'])*10))==b)) for b in range(10)),
                calc=res, replay=dict(great=r['n300'],ok=r['n100'],meh=r['n50'],miss=r['miss']),
                v8=x8, player=r['player'], user_id=(r['extra'] or {}).get('user_id'), online_id=(r['extra'] or {}).get('online_id'))
# ---- from note-harvest.py (unchanged but for the module prefix) ----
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
def prep(osu_text, md):
    mp = read_osu(osu_text)
    OD, AR, CS, rate, hr = apply_mods(mp, md)
    scale = game_rules.circle_scale(CS); radius = game_rules.OBJECT_RADIUS * scale
    preempt = game_rules.preempt(AR)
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
def note_outcomes(osr, osu_text, r=None, md=None, P=None):   # patched: one judging pass
    """per-note results of one replay. Returns (rows without play keys, reference = unstable_rate result, problems list)."""
    if r is None: r = read_osr(osr)
    if md is None: md = _mods(r['extra'], r['mods'])
    if P is None: P = prep(osu_text, md)
    targets, objs = P['targets'], P['objs']; mp = P['mp']; head_t = {}   # head_t: when each missed head was judged (the reference pass used to hand this to slider_breaks)
    OD, rate, radius = P['OD'], P['rate'], P['radius']
    w300, w100, w50 = game_rules.hit_windows_map(OD); wmiss = game_rules.MISS_WINDOW
    # ---- copied from replay-ur.py unstable_rate (presses, cursor, judging); results checked against it below
    t = 0; prev = 0; presses = []; pkeys = []; track_t = []; track_xy = []; kt = []; kk = []; prel = []; openp = {}
    for fr in r['frames'].split(','):
        if not fr: continue
        w, x, y, z = fr.split('|'); w = int(float(w))
        if w == -12345: continue
        t += w; z = int(float(z)); k = (1 if z & 1 else 0) | (2 if z & 2 else 0)
        if w >= 0 or not track_t: track_t.append(t); track_xy.append((float(x), float(y)))
        new = k & ~prev; gone = prev & ~k
        for bit in (1, 2):
            if gone & bit and bit in openp: prel[openp.pop(bit)] = t
        if new & 1: openp[1] = len(presses); presses.append((t, float(x), float(y))); pkeys.append(1); prel.append(None)
        if new & 2: openp[2] = len(presses); presses.append((t, float(x), float(y))); pkeys.append(2); prel.append(None)
        if kt and t == kt[-1]: kk[-1] = k
        elif not kt or t > kt[-1]: kt.append(t); kk.append(k)
        prev = k
    res = {'300': 0, '100': 0, '50': 0, 'miss': 0}; j = 0; missed = []
    judged = [False] * len(targets); used = set(); hit_by = {}
    for pi, (pt, px, py) in enumerate(presses):
        while j < len(targets) and (judged[j] or pt > targets[j]['t'] + w50):
            if not judged[j]: res['miss'] += 1; judged[j] = True; missed.append(targets[j]['t']); head_t[j] = targets[j]['t'] + w50
            j += 1
        k = j; hit = None
        while k < len(targets) and targets[k]['t'] - wmiss <= pt:
            o = targets[k]
            if not judged[k] and math.hypot(px - o['sx'], py - o['sy']) <= radius: hit = k; break
            k += 1
        if hit is None: continue
        o = targets[hit]; dt = pt - o['t']
        if dt < -w50:
            if hit == j: res['miss'] += 1; judged[hit] = True; missed.append(o['t']); head_t[hit] = pt
            continue
        for m in range(j, hit):
            if not judged[m] and targets[m]['t'] < o['t']: res['miss'] += 1; judged[m] = True; missed.append(targets[m]['t']); head_t[m] = pt
        judged[hit] = True; used.add(pi); hit_by[hit] = pi
        res['300' if abs(dt) <= w300 else '100' if abs(dt) <= w100 else '50'] += 1
    t_first = targets[0]['t'] if targets else 0; t_last = targets[-1]['t'] if targets else 1
    last_press = presses[-1][0] if presses else t_first
    tail = [targets[k]['t'] for k in range(len(targets)) if not judged[k] and k >= j]
    res['miss'] += len(tail)
    finished = bool(r['frames']) and last_press >= t_last - 2000
    if finished: missed += tail
    else: missed += [x for x in tail if x <= last_press]
    free = [p for i, p in enumerate(presses) if i not in used]
    in_stream = stream_notes(targets, rate, radius)
    byt0 = {}
    for i, o in enumerate(targets): byt0.setdefault(o['t'], []).append(i)
    taken = set(); kind_of = {}; letters = []
    for T in sorted(missed):
        k = next((i for i in byt0.get(T, []) if i not in taken), None)
        if k is not None: taken.add(k)
        if k is not None and in_stream[k]: kd = _stream_miss_kind(k, targets, presses, radius)
        else: kd = _miss_kind(T, targets, free, track_t, track_xy, radius, w50)
        letters.append(kd[0])
        if k is not None: kind_of[k] = kd[0]
    reach = t_last if finished else last_press
    # ---- end of copied part
    problems = []
    if len(hit_by) < 10: return None, None, ['fewer than 10 hits']
    globals()['_W50'] = w50; globals()['_PREEMPT'] = P['preempt']; globals()['_HEAD_T'] = head_t   # for slider_breaks
    # extra presses (replay-ur.py v8 rules): "double" and "stray" mistakes, each given to the nearest note in time
    times = [o['t'] for o in targets]
    bodies = [(o['t'], o.get('end', o['t'])) for o in objs if o['kind'] in ('slider', 'spinner')]
    hit_press_t = sorted(presses[pi][0] for pi in hit_by.values())
    extra = collections.Counter(); xcls = collections.Counter(); xtype = collections.Counter()
    for i, (pt, px, py) in enumerate(presses):
        if i in used or pt > reach + wmiss: continue
        if any(a <= pt <= b for a, b in bodies): xcls['hold'] += 1; continue
        jj = bisect.bisect_left(times, pt); cand = [x for x in (jj - 1, jj) if 0 <= x < len(times)]
        near = min([abs(pt - times[x]) for x in cand] or [1e9])
        if near > EXTRA_NEAR * wmiss: xcls['idle'] += 1; continue
        if 0 < jj < len(times):
            g = times[jj] - times[jj - 1]
            if g >= 300 * rate and min(pt - times[jj - 1], times[jj] - pt) >= 0.35 * g: xcls['rhythm'] += 1; continue
        j2 = bisect.bisect_left(hit_press_t, pt); dh = min([abs(pt - hit_press_t[x]) for x in (j2 - 1, j2) if 0 <= x < len(hit_press_t)] or [1e9])
        if dh <= 150 * rate: c = 'double'
        elif near <= w50 + TIMING_EXTRA: c = 'stray'
        else: xcls['idle'] += 1; continue
        kn = min(cand, key=lambda x: abs(pt - times[x])); xcls[c] += 1; extra[kn] += 1; xtype[(kn, c)] += 1
    # sliders, one at a time through replay-ur.py's slider simulation
    sb_reach = float('inf') if finished else reach
    sl = {}; tot = collections.Counter()
    for k, o in enumerate(targets):
        if o['kind'] != 'slider': continue
        s = slider_breaks([(k, o)], kt, kk, track_t, track_xy, radius, mp['TR'], mp['ver'], hit_by, presses, pkeys, sb_reach)
        sl[k] = s
        for c in ('breaks', 'brk_key', 'brk_aim', 'ticks', 'tick_miss', 'tails', 'tail_miss'): tot[c] += s[c]
    press_at = collections.defaultdict(set)
    for i, (pt, _, _) in enumerate(presses): press_at[pt].add(pkeys[i])
    # grade of each hit with osu!lazer's own hit windows (OsuHitWindows: the window is floored, then 0.5 ms taken off), which
    # matches lazer's saved 300/100/50 counts far better than the unrounded windows; whether a press hits or misses stays
    # replay-ur.py's decision, so misses and miss types line up with play-history.csv exactly
    g300, g100 = math.floor(80 - 6 * OD) - 0.5, math.floor(140 - 8 * OD) - 0.5
    pre = P['preempt']
    def wrong_note(k):
        """o3: 1 = a press within the 50 window of this missed note landed on another note that was visible at that moment
        (on screen, not yet past its own 50 window) more than 2 radii away from it, and not the very next/previous note within 200 ms (that is being early or late):
        the clearest sign of a misread"""
        T = targets[k]['t']
        for pt, px, py in presses:
            if abs(pt - T) > w50: continue
            for j in range(max(0, k - 8), min(len(targets), k + 9)):
                if j == k: continue
                q = targets[j]
                if math.hypot(q['sx'] - targets[k]['sx'], q['sy'] - targets[k]['sy']) <= 2 * radius: continue   # neighbours in tight patterns aren't a different place
                if abs(j - k) == 1 and abs(q['t'] - T) < 200 * rate: continue   # the very next/previous note close in time: early or late, not a misread
                if q['t'] - pre <= pt <= q['t'] + w50 and math.hypot(px - q['sx'], py - q['sy']) <= radius: return 1
        return 0
    # o4: on a miss, the nearest press (in time) that wasn't used to hit another note, within lazer's miss window: its timing
    # (real ms, - = early) and how far it landed from the note's centre (radii). Blank when there was no such press (a dropped tap).
    free_i = [i for i in range(len(presses)) if i not in used]; free_t = [presses[i][0] for i in free_i]
    def miss_press(k):
        T = targets[k]['t']; b = bisect.bisect_left(free_t, T); best = None
        for c in (b - 1, b):
            if 0 <= c < len(free_t) and abs(free_t[c] - T) <= wmiss and (best is None or abs(free_t[c] - T) < abs(free_t[best] - T)): best = c
        if best is None: return {}
        pt, px, py = presses[free_i[best]]
        return dict(press_err_ms=round((pt - T) / rate, 1), press_dist=round(math.hypot(px - targets[k]['sx'], py - targets[k]['sy']) / radius, 3))
    rows = []
    for k, o in enumerate(targets):
        x = dict(note_idx=o['idx'], reached=int(k in hit_by or k in taken))   # reached = judged (hit or missed); notes after a fail/quit = 0
        if k in hit_by:
            pi = hit_by[k]; pt, px, py = presses[pi]; dt = pt - o['t']
            x.update(judgement=300 if abs(dt) <= g300 else 100 if abs(dt) <= g100 else 50, hit_err_ms=round(dt / rate, 1),
                     off_dist=round(math.hypot(px - o['sx'], py - o['sy']) / radius, 3),
                     key=3 if len(press_at[pt]) > 1 else pkeys[pi])
            if k > 0:
                sx, sy = _end_xy(targets[k - 1]); vx, vy = o['sx'] - sx, o['sy'] - sy; L = math.hypot(vx, vy)
                if L >= 1:
                    ex, ey = px - o['sx'], py - o['sy']; ux, uy = vx / L, vy / L
                    x.update(off_along=round((ex * ux + ey * uy) / radius, 3), off_side=round((ex * uy - ey * ux) / radius, 3))
        elif k in taken:
            x.update(judgement=0, miss_type=kind_of.get(k), wrong_note=wrong_note(k), **miss_press(k))
        x.update(extra_presses=extra.get(k, 0), extra_double=xtype.get((k, 'double'), 0), extra_stray=xtype.get((k, 'stray'), 0))
        if k in sl and x['reached']:
            s = sl[k]
            x.update(slider_break=int(s['breaks'] > 0), sb_cause=('k' if s['brk_key'] else 'a') if s['breaks'] else None,
                     ticks=s['ticks'], ticks_missed=s['tick_miss'], tail_dropped=s['tail_miss'] if s['tails'] else None)
        rows.append(x)
    return rows, dict(rate=rate), problems
# ---- the front: one play in, one record out (written 2026-11-29 for the oO!ps core) ----
FORMAT_VERSION = 1
MODELLED_MODS = ['EZ', 'HD', 'HR', 'DT', 'HT', 'FL', 'DA']                  # the mods the model reads (the map-and-mods key). This list is code: reading a new mod needs new code
TOO_SHORT_NOTES = 20; TOO_FEW_HITS = 10                                     # defaults; the release's mods.json carries the lists and limits below as policy (judge_play's `policy`)
HARMLESS_MODS = ['NF', 'SD', 'PF', 'AC', 'CL', 'SV2', 'SO']                   # do not change what the model reads: fail conditions (NF SD PF AC), scoring (CL SV2; every play is judged by lazer's rules from the cursor and keys), spinners (SO; no board reads spinners). Checked 2026-11-29
UNMODELLED_SETTINGS = {'HD': ['only_fade_approach_circles'], 'FL': ['size_multiplier', 'follow_delay', 'combo_based_size']}   # settings that change what is played but that the model does not read: tagged like a fun mod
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

NOTE_FIELDS = ['note_idx', 'reached', 'judgement', 'hit_err_ms', 'off_dist', 'off_along', 'off_side', 'key', 'miss_type', 'wrong_note', 'press_err_ms', 'press_dist', 'extra_presses', 'extra_double', 'extra_stray', 'slider_break', 'sb_cause', 'ticks', 'ticks_missed', 'tail_dropped', 'cur_min', 'cur_min_dt', 'cur_at', 'on_circle_ms', 'cur_top', 'cur_press', 'cur_brake', 'cur_jerk', 'cur_top_px', 'cur_press_px', 'cur_brake_px', 'cur_jerk_px', 'press_along', 'press_side']
def _osr_header(b):
    i = 5; md5, i = _str(b, i); player, i = _str(b, i); _, i = _str(b, i); i += 12 + 4 + 2 + 1 + 4; _, i = _str(b, i); ticks, = struct.unpack_from('<q', b, i); return md5, player, (ticks - 621355968000000000) / 1e7
def _seg_min(px, py, ax, ay, bx, by):
    dx, dy = bx - ax, by - ay; L2 = dx * dx + dy * dy; u = 0.0 if L2 <= 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / L2)); return math.hypot(px - (ax + u * dx), py - (ay + u * dy)), u
def _cursor_on_misses(r, osu_text, md, missed_idx, P=None):
    """for every missed note, where the cursor was while the note could be hit (v7cursor.py): cur_min = the closest it came to the note's centre inside the note's 50 window,
    in radii (the path taken as straight between frames); cur_min_dt = when, ms from the note's time (real time); cur_at = how far it was at the note's own time, in radii"""
    P = P or prep(osu_text, md); radius, rate = P['radius'], P['rate']; w50 = game_rules.hit_windows_map(P['OD'])[2]; t = 0; tt = []; xy = []; out = {}
    for fr in r['frames'].split(','):
        if not fr: continue
        w, x, y, z = fr.split('|'); w = int(float(w))
        if w == -12345: continue
        t += w
        if w >= 0 or not tt: tt.append(t); xy.append((float(x), float(y)))
    for o in P['targets']:
        if o['idx'] not in missed_idx: continue
        T = o['t']; ox, oy = o['sx'], o['sy']; a = T - w50; z = T + w50; c0 = _cursor_at(a, tt, xy); c1 = _cursor_at(z, tt, xy); cT = _cursor_at(T, tt, xy)
        if c0 is None or cT is None: continue
        i0 = bisect.bisect_right(tt, a); i1 = bisect.bisect_left(tt, z); pts = [(a, c0)] + [(tt[i], xy[i]) for i in range(i0, i1)] + [(z, c1)]; best = (1e9, 0.0)
        for (ta, pa), (tb, pb) in zip(pts[:-1], pts[1:]):
            d, u = _seg_min(ox, oy, pa[0], pa[1], pb[0], pb[1])
            if d < best[0]: best = (d, ta + u * (tb - ta) - T)
        out[o['idx']] = (round(best[0] / radius, 3), round(best[1] / rate, 1), round(math.hypot(cT[0] - ox, cT[1] - oy) / radius, 3))
    return out
def _track(r):
    """the replay's cursor track: times (map ms) and positions (osu! pixels)"""
    t = 0; tt = []; xy = []
    for fr in r['frames'].split(','):
        if not fr: continue
        w, x, y, z = fr.split('|'); w = int(float(w))
        if w == -12345: continue
        t += w
        if w >= 0 or not tt: tt.append(t); xy.append((float(x), float(y)))
    return tt, xy
def _motion(tt, xy, a, i, radius, rate):
    """speed (radii per second), acceleration and jerk between the frames a..i, each at the middle of what it is taken from; real time"""
    sp = []
    for q in range(max(1, a), i + 1):
        dt = tt[q] - tt[q - 1]
        if dt > 0: sp.append(((tt[q] + tt[q - 1]) / 2.0, math.hypot(xy[q][0] - xy[q - 1][0], xy[q][1] - xy[q - 1][1]) / radius / (dt / rate / 1000.0)))
    def diff(s): return [((ta + tb) / 2.0, (vb - va) / ((tb - ta) / rate / 1000.0)) for (ta, va), (tb, vb) in zip(s[:-1], s[1:]) if tb > ta]
    ac = diff(sp); return sp, ac, diff(ac)
def _cursor_on_notes(r, P, rows):
    """what the cursor did at every note (core 1.0.9, asked by iyc 2026-11-30). Hits: on_circle_ms = how long the cursor had been on the circle when the key went down
    (real ms; back to its last entry, at most 1000 ms of map time); and over the move into the note (from the note before, at most 500 ms): cur_top = the top speed,
    cur_press = the speed when the key went down (radii per second), cur_brake = the hardest braking (radii per second squared), cur_jerk = the root mean square of
    the jerk (radii per second cubed; rough: a replay keeps about 60 positions a second). Misses with a press: press_along / press_side = where the cursor was when that
    press came, from the note's centre, along and across the line from the note before to the note after (radii; plus = ahead)."""
    radius, rate = P['radius'], P['rate']; tt, xy = _track(r); T = P['targets']; pos = {o['idx']: k for k, o in enumerate(T)}; out = {}
    if len(tt) < 3: return out
    for x in rows:
        k = pos.get(x['note_idx'])
        if k is None or not x.get('reached'): continue
        o = T[k]; ox, oy = o['sx'], o['sy']; d = {}
        if x.get('judgement') and x.get('hit_err_ms') is not None:
            tp = o['t'] + x['hit_err_ms'] * rate; i = bisect.bisect_right(tt, tp) - 1
            if i < 1: continue
            dist = lambda q: math.hypot(xy[q][0] - ox, xy[q][1] - oy); j = i; ent = None
            if dist(i) > radius: ent = tp
            while ent is None and j > 0 and tt[j] >= tp - 1000.0:
                d0 = dist(j - 1)
                if d0 > radius:
                    d1 = dist(j); u = (d0 - radius) / (d0 - d1) if d0 > d1 else 1.0; ent = tt[j - 1] + u * (tt[j] - tt[j - 1]); break
                j -= 1
            d['on_circle_ms'] = round(max(0.0, min(1000.0, tp - (ent if ent is not None else tp - 1000.0))) / rate, 1)
            t0 = max(T[k - 1]['t'] if k > 0 else tp - 500.0, tp - 500.0); sp, ac, jk = _motion(tt, xy, bisect.bisect_left(tt, t0), i, radius, rate)
            if sp:
                d.update(cur_top=round(max(v for _, v in sp), 2), cur_press=round(sp[-1][1], 2), cur_brake=round(max([0.0] + [-a for _, a in ac]), 1))
                if jk: d['cur_jerk'] = round((sum(j_ * j_ for _, j_ in jk) / len(jk)) ** 0.5, 0)
                d.update(cur_top_px=round(d['cur_top'] * radius, 1), cur_press_px=round(d['cur_press'] * radius, 1), cur_brake_px=round(d['cur_brake'] * radius, 0))   # the same in osu! pixels of the 512 x 384 playfield (iyc 2026-11-30 20:49; app round 7): Hard Rock and Easy change the circle, not the pixel
                if jk: d['cur_jerk_px'] = round(d['cur_jerk'] * radius, 0)
        elif x.get('judgement') == 0 and x.get('press_err_ms') is not None:
            c = _cursor_at(o['t'] + x['press_err_ms'] * rate, tt, xy); p0 = _end_xy(T[k - 1]) if k > 0 else (ox, oy); p1 = (T[k + 1]['sx'], T[k + 1]['sy']) if k + 1 < len(T) else (ox, oy); vx, vy = p1[0] - p0[0], p1[1] - p0[1]; L = math.hypot(vx, vy)
            if c is not None and L >= 1:
                ex, ey = c[0] - ox, c[1] - oy; ux, uy = vx / L, vy / L; d.update(press_along=round((ex * ux + ey * uy) / radius, 3), press_side=round((ex * uy - ey * ux) / radius, 3))
        if d: out[x['note_idx']] = d
    return out
def cursor_trace(osr_bytes, osu_bytes):
    """The whole cursor track of one replay with its speed, acceleration and jerk at every frame (made on demand, for the Play inspector; nothing of it is stored).
    Returns lists of equal length: t_real_ms, x, y (osu! pixels), speed (radii per second), accel (radii per second squared), jerk (radii per second cubed); each of the
    last three is taken from the frames just before the frame it stands at (None at the start). Jerk is rough: a replay keeps about 60 positions a second."""
    r = read_osr(osr_bytes); osu_text = osu_bytes.decode('utf-8-sig', errors='replace').replace('\r\n', '\n').replace('\r', '\n'); P = prep(osu_text, _mods(r['extra'], r['mods'])); radius, rate = P['radius'], P['rate']; tt, xy = _track(r); n = len(tt)
    sp = [None] * n; ac = [None] * n; jk = [None] * n; pv = None; pa = None
    for q in range(1, n):
        dt = (tt[q] - tt[q - 1]) / rate / 1000.0
        if dt <= 0: sp[q], ac[q], jk[q] = sp[q - 1], ac[q - 1], jk[q - 1]; continue
        v = math.hypot(xy[q][0] - xy[q - 1][0], xy[q][1] - xy[q - 1][1]) / radius / dt; sp[q] = round(v, 3)
        if pv is not None:
            a = (v - pv[1]) / max((tt[q] - pv[0]) / rate / 1000.0, 1e-6); ac[q] = round(a, 1)
            if pa is not None: jk[q] = round((a - pa[1]) / max((tt[q] - pa[0]) / rate / 1000.0, 1e-6), 0)
            pa = (tt[q], a)
        pv = (tt[q], v)
    return dict(radius_px=radius, rate=rate, frames=n, t_real_ms=[round(t / rate, 1) for t in tt], x=[p[0] for p in xy], y=[p[1] for p in xy], speed=sp, accel=ac, jerk=jk, speed_px=[None if v is None else round(v * radius, 1) for v in sp], accel_px=[None if v is None else round(v * radius, 0) for v in ac], jerk_px=[None if v is None else round(v * radius, 0) for v in jk])
def judge_play(osr_bytes, osu_bytes, policy=None):
    """One play judged by lazer's rules. In: the replay file's bytes and its beatmap file's bytes. Out: {'format_version', 'header': {...}, 'notes': [one record per circle and
    slider of the map, named fields]}. header['judged'] says whether the notes could be judged; header['reasons'] is a LIST of reason codes (empty = nothing against the play
    as far as the play itself shows). A play that cannot be judged has judged False, one reason ('mode', 'auto_mod', 'wrong_map', 'too_few_hits' or 'unreadable', with header['error']) and no notes.
    Reasons that depend on facts outside the two files (the map's online status, signed in or not) are NOT decided here: they are decided when levels are worked out,
    from what the app passes in then, so a change of a map's status never needs a play to be judged again.
    Reads no file, keeps nothing between calls, knows no player. Times are in real time (the rate taken out) unless a field says otherwise."""
    import hashlib
    pol = policy or {}; HARM = pol.get('harmless', HARMLESS_MODS); AUTO = set(pol.get('automation', AUTO_MODS)); UNREAD = pol.get('unread_settings', UNMODELLED_SETTINGS)   # policy: the release's mods.json; the constants above when none is passed
    head = dict(replay_sha256=hashlib.sha256(osr_bytes).hexdigest(), map_sha256=hashlib.sha256(osu_bytes).hexdigest(), judged=True, reasons=[])
    def fail(code, text=''): head.update(judged=False, reasons=[code], error=text); return dict(format_version=FORMAT_VERSION, header=head, notes=[])
    try:
        if osr_bytes[0] != 0: head['mode'] = int(osr_bytes[0]); return fail('mode')
        md5, player, ts = _osr_header(osr_bytes); r = read_osr(osr_bytes)
    except Exception as e: return fail('unreadable', 'replay: ' + repr(e)[:120])
    osu_text = osu_bytes.decode('utf-8-sig', errors='replace').replace('\r\n', '\n').replace('\r', '\n'); ex = r['extra'] or {}
    md = _mods(r['extra'], r['mods']); mods = ''.join(md) or 'NM'; msets = ' '.join(a + '(' + ','.join('%s=%s' % (k, v) for k, v in st.items()) + ')' for a, st in md.items() if st)
    head.update(mode=0, client='lazer' if r['extra'] is not None else 'stable', game_version=r['version'], player_name=player, played_at_unix=ts, map_md5=md5, map_md5_matches=hashlib.md5(osu_bytes).hexdigest() == md5,
                mods_played=mods, mod_settings_played=msets, key_mods=canon_mods(mods), key_settings=canon_settings(mods, msets), unmodelled_mods=sorted([a for a in md if MOD_ALIAS.get(a, a) not in MODELLED_MODS and a not in HARM and a not in AUTO] + ['%s(%s)' % (a, k) for a, ks in UNREAD.items() for k in ks if k in (md.get(a) or {})]),
                failed=ex.get('rank') == 'F', no_fail='NF' in md, counts_300=r['n300'], counts_100=r['n100'], counts_50=r['n50'], counts_miss=r['miss'])
    if set(md) & AUTO: return fail('auto_mod')
    if not head['map_md5_matches']: return fail('wrong_map', 'the beatmap file is not the one the replay was played on (another version of the map, or another map)')
    try: P = prep(osu_text, md); rows, ref, probs = note_outcomes(osr_bytes, osu_text, r, md, P)
    except Exception as e: return fail('unreadable', 'judging: ' + repr(e)[:120])
    if rows is None and probs == ['fewer than 10 hits']: return fail('too_few_hits', 'fewer than %d notes were hit' % TOO_FEW_HITS)
    if rows is None or probs: return fail('unreadable', '; '.join(probs or [])[:200])
    cur = _cursor_on_misses(r, osu_text, md, {x['note_idx'] for x in rows if x.get('judgement') == 0}, P)
    for x in rows:
        if x['note_idx'] in cur: x['cur_min'], x['cur_min_dt'], x['cur_at'] = cur[x['note_idx']]
    con = _cursor_on_notes(r, P, rows)
    for x in rows: x.update(con.get(x['note_idx'], {}))
    notes = [{k: x.get(k) for k in NOTE_FIELDS} for x in rows]; hit = [x for x in notes if x['judgement']]; errs = [x['hit_err_ms'] for x in hit]; n = len(errs)
    mean = sum(errs) / n if n else None; sd = (sum((e - mean) ** 2 for e in errs) / n) ** 0.5 if n else None
    head.update(notes=len(notes), notes_reached=sum(x['reached'] for x in notes), judged_300=sum(x['judgement'] == 300 for x in notes), judged_100=sum(x['judgement'] == 100 for x in notes), judged_50=sum(x['judgement'] == 50 for x in notes), judged_miss=sum(x['judgement'] == 0 for x in notes),
                slider_breaks=sum(1 for x in notes if x['slider_break']), tails_dropped=sum(1 for x in notes if x['tail_dropped']), ticks_missed=sum(x['ticks_missed'] or 0 for x in notes), wrong_note_misses=sum(1 for x in notes if x['wrong_note']), extra_presses=sum(x['extra_presses'] or 0 for x in notes),
                unstable_rate=round(10 * sd, 1) if n >= 10 else None, offset_ms=round(mean, 1) if n >= 10 else None, share_early=round(sum(e < 0 for e in errs) / n, 3) if n else None, press_dist_mean_radii=round(sum(x['off_dist'] for x in hit) / n, 3) if n else None,
                rate=ref.get('rate') if isinstance(ref, dict) else None)
    if head['failed']: head['reasons'].append('failed')
    if head['unmodelled_mods']: head['reasons'].append('fun_mod')
    if len(notes) < pol.get('too_short_notes', TOO_SHORT_NOTES): head['reasons'].append('too_short')
    return dict(format_version=FORMAT_VERSION, header=head, notes=notes)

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
judge_play = _one_at_a_time(judge_play); cursor_trace = _one_at_a_time(cursor_trace)
