import re,sys,bisect
# segs.py <vmlinux.wat> <log>: names the data segment of every string kstrdup_const() did not copy
segs=[];st=[];on=False
for l in open(sys.argv[1]):
    if not on:
        on='func $__wasm_init_memory' in l; continue
    if l.strip().startswith('data.drop'): break
    m=re.search(r'i32\.const (\d+)',l)
    if m: st.append(int(m[1])); continue
    m=re.search(r'memory\.(init|fill)(?: \$(.+))?',l.strip())
    if m:
        if len(st)>=3: segs.append((st[-3],st[-1],m[2] or 'fill'))
        else: print('odd',l.strip(),st)
        st=[]
segs.sort(); starts=[s[0] for s in segs]
from collections import Counter
c=Counter()
seen={}
for l in open(sys.argv[2],errors='replace'):
    m=re.search(r'KSC (\d+) (.*)',l)
    if m:
        a=int(m[1]);i=bisect.bisect(starts,a)-1
        n=segs[i][2] if i>=0 and a<segs[i][0]+max(segs[i][1],1) else 'OUTSIDE'
        k='rodata' if n.startswith('.rodata') else n
        c[k]+=1; seen.setdefault(k,set()).add(m[2])
print(c)
for k in seen:
    if k!='rodata': print(k,sorted(seen[k])[:20])
ro=[i for i,s in enumerate(segs) if s[2].startswith('.rodata')]
print('segments',len(segs),'rodata span idx',ro[0],ro[-1],'count',len(ro))
