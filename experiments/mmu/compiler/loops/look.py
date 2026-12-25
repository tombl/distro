from collections import Counter
from pathlib import Path
import json
def read(n):
 ops=[]
 for l in Path('out/'+n+'.ops').open():
  if l.startswith('F'):
   if ops:yield f,ops
   f=int(l.split()[1]);ops=[]
  else:ops.append(tuple(map(int,l.split())))
 if ops:yield f,ops
def scope(ops):
 stack=[];loops=[];where={}
 for i,(pc,x,*a) in enumerate(ops):
  if x in (2,3,4,6,31):stack.append(i)
  if x==3:loops.append(i)
  if x in (11,24) and stack:
   k=stack.pop()
   if ops[k][1]==3:loops.pop();where[k]=i
 return where
def mem(x):return 0x28<=x<=0x3e
def name(x):
 return {2:'block',3:'loop',4:'if',5:'else',11:'end',12:'br',13:'brif',15:'ret',16:'call',17:'ind',26:'drop',27:'select',32:'g',33:'s',34:'t',40:'ld',45:'ld8',54:'st',58:'st8',65:'c',69:'eqz',70:'eq',71:'ne',73:'ltu',75:'gtu',106:'+',107:'-',108:'*',113:'&',114:'|',116:'<<',118:'>>'}.get(x,hex(x))
def fmt(ops):
 return ' '.join(name(x)+(str(a) if x in (12,13,16,32,33,34,65) or mem(x) else '') for p,x,a,*r in ops)
names='busybox rg sqlite clang'.split()
if __name__=='__main__':
 report={}
 for n in names:
  c=Counter();top=[];hits=[]
  for f,ops in read(n):
   loops=scope(ops)
   data={}
   for k,z in loops.items():
    b=ops[k+1:z]; opcodes={o[1] for o in b}
    call=bool(opcodes & {16,17,18,19,20,21,0xfc,0xfd,0xfe,6,31})
    simple=not call and not opcodes & {3,0xe,0x18} and z-k<=128
    data[k]=(call,simple)
   active=[];inv=Counter()
   for i,o in enumerate(ops):
    p,x,a,*r=o
    if active and i==loops[active[-1]]:active.pop()
    if x==3:active.append(i)
    if not mem(x) or not r[0]: continue
    w=r[0];c['all']+=w
    if len(o)==10:c['ssa']+=w
    if not active:continue
    k=active[-1]
    entry,iters=ops[k][-2:]
    assert w<=iters,(o,ops[k])
    inv[k]+=w
    c['loop']+=w
    if len(o)==10:
     kind=o[-2]
     c['other inv stride'.split()[kind]]+=w
     if kind:
      c['ideal']+=max(0,w-entry)
      if not data[k][0]:c['nocall']+=max(0,w-entry)
      if data[k][1]:c['small']+=max(0,w-entry)
    if data[k][1]:
     c['anysmall']+=w
   for k,w in inv.items():
    pc,_,_,entry,iters=ops[k]
    if w<10000: continue
    body=ops[k+1:loops[k]]
    no=','.join(str(o[-2])+'@'+str(o[-1]) if len(o)==10 else '?' for o in body if mem(o[1]))
    top.append((w,f,pc,iters,entry,len(body),no[:40],fmt(body[:55])))
    if data[k][1]:hits.append(top[-1])
  report[n]=c
  print(n, c['all'], {k:round(v*100/c['all'],2) for k,v in c.items()})
  Path('out/'+n+'.tops').write_text('\n'.join(str(x) for x in sorted(top,reverse=True)[:35]))
  Path('out/'+n+'.leaf').write_text('\n'.join(str(x) for x in sorted(hits,reverse=True)[:35]))


 Path('out/loops.json').write_text(json.dumps(report,indent=2)+'\n')
