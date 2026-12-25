# owners.py SMAPS...: classify.py's groups, with the kernel, the disk image and the buffer pool told apart by size
import re,sys
M=2**20;G=2**30
for f in sys.argv[1:]:
    V=[]
    for l in open(f):
        m=re.match(r'([0-9a-f]+)-([0-9a-f]+) (\S+) \S+ \S+ \d+\s*(.*)',l)
        if m: V.append([int(m[1],16),int(m[2],16),m[3],m[4],0])
        elif l.startswith('Rss:'): V[-1][4]=int(l.split()[1])/1024
    spans=[]
    for a,b,*_ in V:
        if spans and a==spans[-1][1]: spans[-1][1]=b
        else: spans.append([a,b])
    big=next(s for s in spans if s[1]-s[0]>=1000*G); D=[v for v in V if v[2][1]=='w' and v[2][3]=='p' and v[3]!='[stack]']
    base=next(v[0] for v in D if big[0]<=v[0]<big[1])//(4*G)*(4*G); R={}; procs=[]; rest={}
    for v in D:
        a,b,p,n,r=v; s=(b-a)/M; o=a-base
        if 0<=o<1024*G:
            if o<4*G: k='JS heaps'
            elif s==928: k='kernel memory'
            elif 129<s<129.2 or 135<s<137: k='disk image'
            elif o<32*G and s<=2.01: k='other buffers'
            elif s>1.05 or o>=32*G: k='process memories'; procs.append(round(s))
            else: k='other buffers'
        elif 'x' in p: k='V8 code range' if s>400 else 'wasm code'
        elif abs(s-8)<.07: k='thread stacks'
        else: rest.setdefault(a>>34,[]).append(v); continue
        x=R.setdefault(k,[0,0,0]); x[0]+=s;x[1]+=1;x[2]+=r
    for g,vs in rest.items():
        k='malloc' if len(vs)>100 or any(72.8<(v[1]-v[0])/M<72.95 for v in vs) or (len(vs)>20 and sum(v[1]-v[0] for v in vs)/M>100) else ('one block %.0f'%(sum(v[1]-v[0] for v in vs)/M) if sum(v[1]-v[0] for v in vs)/M>100 else 'small')
        for v in vs: x=R.setdefault(k,[0,0,0]); x[0]+=(v[1]-v[0])/M;x[1]+=1;x[2]+=v[4]
    print('==',f,round(sum(x[0] for x in R.values())),'MiB, resident',round(sum(x[2] for x in R.values())))
    for k,x in sorted(R.items(),key=lambda x:-x[1][0]): print('  %-20s %6.0f %5d  resident %5.0f'%(k,*x))
    print('  processes',sorted(procs,reverse=True))
