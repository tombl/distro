# Which address-taken functions make indirect call types "may fork"?
import sys; sys.argv=[sys.argv[0]]+sys.argv[1:]
import re,collections,subprocess
def run(*a): return subprocess.run(a,capture_output=True,text=True,errors='replace').stdout
path=sys.argv[1]; seed=set(sys.argv[2].split(','))
x=run('wasm-objdump','-x',path); sig={};name={};size={};tab=set();sec='';ty={}
for l in x.split('\n'):
  m=re.match(r'^(\w+)\[',l); sec=m[1] if m else sec
  m=re.match(r'^ - type\[(\d+)\] (.*)',l); 
  if m: ty[int(m[1])]=m[2]
  m=re.match(r'^ - func\[(\d+)\] sig=(\d+)(?: <(.*?)>)?',l)
  if m: sig[int(m[1])]=int(m[2]); name[int(m[1])]=m[3] or ''
  m=re.match(r'^ - func\[(\d+)\] size=(\d+)',l)
  if m: size[int(m[1])]=int(m[2])
  if sec=='Elem':
    m=re.search(r'ref\.func:(\d+)',l)
    if m: tab.add(int(m[1]))
cur=None;C=collections.defaultdict(set);I=collections.defaultdict(collections.Counter)
for l in run('wasm-objdump','-d',path).split('\n'):
  m=re.match(r'^[0-9a-f]+ func\[(\d+)\]',l)
  if m: cur=int(m[1]); continue
  m=re.search(r'\|\s+call (\d+)',l)
  if m: C[cur].add(int(m[1])); continue
  m=re.search(r'\|\s+call_indirect.*\(type (\d+)\)',l)
  if m: I[cur][int(m[1])]+=1
R={f for f,n in name.items() if n in seed}
def close(R,ind):
  R=set(R)
  while 1:
    T={sig[f] for f in R if f in tab} if ind else set()
    N={f for f in size if f not in R and (C[f]&R or any(t in T for t in I[f]))}
    if not N: return R
    R|=N
D=close(R,False); A=close(R,True); tot=sum(size.values())
print('direct',len(D),'%.0f%%'%(100*sum(size.get(f,0) for f in D)/tot),'all',len(A),'%.0f%%'%(100*sum(size.get(f,0) for f in A)/tot))
by=collections.defaultdict(list)
for f in D&tab: by[sig[f]].append(name[f])
for t,v in sorted(by.items(),key=lambda q:-len(q[1])): print(t,ty[t],'taken+direct-may',len(v),'of taken',sum(sig[f]==t for f in tab),'icall sites',sum(c[t] for c in I.values()),v[:7])
for t in by:
  callers=[name[f] for f in I if I[f][t]]; print('  callers of',ty[t],len(callers),callers[:24])
