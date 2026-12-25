import subprocess,re,sys,collections
def run(*a): return subprocess.run(a,capture_output=True,text=True,errors='replace').stdout
def an(path,seeds):
  x=run('wasm-objdump','-x',path); sig={};name={};size={};tab=set();sec=''
  for l in x.split('\n'):
    m=re.match(r'^(\w+)\[',l)
    if m: sec=m[1]
    m=re.match(r'^ - func\[(\d+)\] sig=(\d+)(?: <(.*?)>)?',l)
    if m: sig[int(m[1])]=int(m[2]); name[int(m[1])]=m[3] or ''
    m=re.match(r'^ - func\[(\d+)\] size=(\d+)',l)
    if m: size[int(m[1])]=int(m[2])
    if sec=='Elem':
      m=re.search(r'ref\.func:(\d+)|= func\[(\d+)\]',l)
      if m: tab.add(int(m[1] or m[2]))
  d=run('wasm-objdump','-d',path); cur=None;C=collections.defaultdict(list);I=collections.defaultdict(list)
  for l in d.split('\n'):
    m=re.match(r'^[0-9a-f]+ func\[(\d+)\]',l)
    if m: cur=int(m[1]); continue
    m=re.search(r'\|\s+(?:return_)?call (\d+)',l)
    if m: C[cur].append(int(m[1])); continue
    m=re.search(r'\|\s+(?:return_)?call_indirect.*?(?:type |\(type )?(\d+)(?: <|\)|$)',l)
    if m: I[cur].append(int(re.findall(r'\d+',l.split('call_indirect')[1])[-1] if '(type' in l else re.findall(r'\d+',l.split('call_indirect')[1])[0]))
  S={f for f,n in name.items() if n in seeds}
  if not S: return None
  def close(ind):
    R=set(S)
    while 1:
      T={sig[f] for f in R if f in tab} if ind else set()
      N={f for f in size if f not in R and (any(c in R for c in C[f]) or any(t in T for t in I[f]))}
      if not N: break
      R|=N
    sites=sum(sum(c in R for c in C[f])+sum(t in T for t in I[f]) for f in R)
    tot=sum(len(v) for v in C.values())+sum(len(v) for v in I.values())
    return len(R),100*len(R)/len(size),100*sum(size.get(f,0) for f in R)/sum(size.values()),sites,100*sites/tot
  return len(size),len(tab),sorted(name[f] for f in S),close(False),close(True)
for spec in sys.argv[1:]:
  p,s=spec.split('=',1); r=an(p,set(s.split(',')))
  print(p.split('/')[-1],r and r[:3]); 
  if r:
    for lab,v in zip(('direct only','with indirect by type'),r[3:]): print('   %-22s funcs %d (%.1f%%) code %.1f%% wrapped sites %d (%.1f%% of calls)'%(lab,*v))
