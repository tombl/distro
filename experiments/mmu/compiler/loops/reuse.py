"""Weighted opportunities; no emitted-code or runtime claims. Value identities
from the WAFFLE frontend. A forward must analysis on structured fallthrough and
explicit branches. The backedge is a barrier. No promotion of unhandled paths."""
from look import *
import json
def meet(a,b):
 if a is None:return b
 if b is None:return a
 if len(a)>len(b):a,b=b,a
 return {k:(min(time,b[k][0]),min(bb,b[k][1])) for k,(time,bb) in a.items() if k in b}
def study(ops,c):
 # Each fact records an access to the same value in the last 128 ops on
 # every predecessor, allowing a guard to cover the union of widths/rights.
 # This is intentionally generous about how cheaply one could get that union.
 st=[];frames=[];bb=0;av={};version={};vals={}
 def pop():return st.pop() if st else None
 def cut():
  nonlocal bb
  st.clear();bb+=1;vals.clear()
 def edge(k):
  if k>=len(frames):return
  fr=frames[-1-k]
  if fr[0]!=3:fr[1]=meet(fr[1],av)
 for j,o in enumerate(ops):
  pc,x,a=o[:3]
  if j%64==0 and av:av={k:z for k,z in av.items() if j-z[0]<=128}
  if x==2:frames.append([x,None,None]);st.clear()
  elif x==3 or x in (6,31):
   frames.append([x,None,None]);cut();av={} if av is not None else None
  elif x==4:
   frames.append([x,None,av]);cut()
  elif x==5:
   edge(0);av=frames[-1][2];frames[-1][2]=None;cut()
  elif x in (11,24):
   if not frames:break
   t,ex,el=frames.pop()
   av=meet(av,meet(ex,el));cut()
  elif x in (12,13):
   edge(a);cut()
   if x==12:av=None
  elif x==14:
   for fr in frames:fr[1]={}
   av=None;cut()
  elif x in (7,25):
   cut();av={}
  elif x in (0,8,9,10,15,18,19,21):cut();av=None
  elif x in (16,17,20,252,253,254):
   av={} if av is not None else None;cut()
  elif x==32:
   st.append((a,version.get(a,0),vals.get(a,(a,version.get(a,0)))))
  elif x in (33,34):
   src=pop();version[a]=pc
   if av is not None:
    if ('l',a) in av:
     av=av.copy();av.pop(('l',a))
   vals[a]=src[2] if src else (a,pc)
   if x==34:st.append((a,pc,vals[a]))
  elif mem(x):
   if x>=54:pop()
   addr=pop()
   if x<54:st.append(None)
   w=o[3]
   c['all']+=w
   if av is None or a>4096:
    c['unknown' if av is None else 'large']+=w
    continue
   keys=[]
   if addr and version.get(addr[0],0)==addr[1]:
    keys.append(('l',addr[0]))
    keys.append(('c',addr[2]))
   if len(o)==10:
    keys.append(('s',o[5]))
    if abs(o[7])<=4096:keys.append(('a',o[6]))
   available={k[0]:av[k] for k in keys if k in av and j-av[k][0]<=128}
   cheap=bool(available.keys() & {'l','c'})
   basic=any(z[1]==bb for k,z in available.items() if k in ('l','c'))
   ssa=cheap or 's' in available
   full=ssa or 'a' in available
   if w:
    if basic:c['basic']+=w
    if cheap:c['local']+=w
    if cheap and not basic:c['cross']+=w
    if ssa:c['ssa']+=w
    if ssa and not cheap:c['extraSSA']+=w
    if full:c['affine']+=w
    if full and not ssa:c['extraAdd']+=w
    if full and not cheap and all(z[1]!=bb for z in available.values()):c['extraAcross']+=w
    if cheap and len(o)==10 and 's' not in available:c['localOnly']+=w
   if keys:
    av=av.copy()
    for k in keys:av[k]=(j,bb)
  elif x==26:pop()
  elif x in (65,66,67,68,35):st.append(None)
  elif x==27:
   pop();pop();pop();st.append(None)
  elif 69<=x<=196:
   pop()
   if not (x in (69,80) or 103<=x<=105 or 121<=x<=123 or 139<=x<=145 or 153<=x<=159 or 167<=x<=196):pop()
   st.append(None)
  else:st.clear()
if __name__=='__main__':
 data={}
 for n in names:
  c=Counter()
  for f,ops in read(n):study(ops,c)
  data[n]=c
  print(n,c['all'],{k:round(v*100/c['all'],3) for k,v in c.items()},flush=True)
 Path('out/reuse.json').write_text(json.dumps(data,indent=2)+'\n')

