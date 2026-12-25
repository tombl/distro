# maps.py SMAPS: private writable mappings (what RLIMIT_DATA counts), by 4 GiB region, size and permissions
import re,sys,collections
V=[];cur=None
for l in open(sys.argv[1]):
    m=re.match(r'([0-9a-f]+)-([0-9a-f]+) (\S+) \S+ \S+ \d+\s*(.*)',l)
    if m: cur=dict(a=int(m[1],16),b=int(m[2],16),p=m[3],n=m[4],rss=0); V.append(cur)
    elif l.startswith('Rss:'): cur['rss']=int(l.split()[1])*1024
D=[v for v in V if v['p'][1]=='w' and v['p'][3]=='p' and v['n']!='[stack]']
M=2**20
print('counted %.0f MiB in %d maps, resident %.0f MiB'%(sum(v['b']-v['a'] for v in D)/M,len(D),sum(v['rss'] for v in D)/M))
R=collections.defaultdict(lambda:[0,0,0,collections.Counter()])
for v in D:
    r=R[v['a']>>40]; s=v['b']-v['a']; r[0]+=s; r[1]+=1; r[2]+=v['rss']; r[3][(v['p'][:3],s)]+=1
for k,r in sorted(R.items(),key=lambda x:-x[1][0]):
    print('TiB %#x: %.0f MiB, %d maps, resident %.0f'%(k,r[0]/M,r[1],r[2]/M))
    for (p,s),c in sorted(r[3].items(),key=lambda x:-x[0][1]*x[1])[:14]: print('     %s %9.2f MiB x %d = %.0f'%(p,s/M,c,s*c/M))
