# classify.py SMAPS...: what RLIMIT_DATA counts, by owner. V8's sandbox holds the JS heap, buffers and wasm memories.
import re,sys
M=2**20; G=2**30
def load(f):
    V=[]
    for l in open(f):
        m=re.match(r'([0-9a-f]+)-([0-9a-f]+) (\S+) \S+ \S+ \d+\s*(.*)',l)
        if m: V.append([int(m[1],16),int(m[2],16),m[3],m[4],0])
        elif l.startswith('Rss:'): V[-1][4]=int(l.split()[1])/1024
    return V
def groups(V):
    # joins mappings, reserved ones too, that touch: one reservation each
    spans=[]
    for a,b,*_ in V:
        if spans and a==spans[-1][1]: spans[-1][1]=b
        else: spans.append([a,b])
    return spans
for f in sys.argv[1:]:
    V=load(f); D=[v for v in V if v[2][1]=='w' and v[2][3]=='p' and v[3]!='[stack]']
    span=groups(V); big=[s for s in span if s[1]-s[0]>=1000*G]
    base=next((v[0] for v in D if big and big[0][0]<=v[0]<big[0][1]),0)//(4*G)*(4*G)
    R={}; mem=[]
    def add(k,v):
        r=R.setdefault(k,[0,0,0]); r[0]+=(v[1]-v[0])/M; r[1]+=1; r[2]+=v[4]
    for v in D:
        a,b,p,n,_=v; o=a-base
        if base and 0<=o<1024*G:
            if o<4*G: add('JS heaps (main cage)',v)
            elif o<8*G or o>=32*G: add('wasm memories',v); mem.append((round((b-a)/M,1),hex(o>>30)))
            else: add('array buffers',v)
        elif 'x' in p: add('V8 code range' if b-a>=400*M else 'wasm code',v)
        elif abs(b-a-8*M)<=64*1024: add('thread stacks',v)
        elif n: add('file data',v)
        else: add('at TiB %#x, GiB %#x'%(a>>40,a>>30),v)
    print('==',f,'counted %.0f MiB, resident %.0f, sandbox %#x'%(sum(r[0] for r in R.values()),sum(r[2] for r in R.values()),base))
    for k,r in sorted(R.items(),key=lambda x:-x[1][0]):
        if r[0]>=8: print('  %-34s %7.0f MiB %5d maps  resident %6.0f'%(k,*r))
    print('  other <8: %.0f MiB'%sum(r[0] for r in R.values() if r[0]<8)); 
    if '-m' in sys.argv[0:0] or len(sys.argv)==2: print('  memories',sorted(mem,reverse=True))
