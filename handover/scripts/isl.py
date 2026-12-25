# isl.py SMAPS: rw maps joined within each 1 GiB granule, large regions only, with offsets
import re,sys,collections
V=[];
for l in open(sys.argv[1]):
    m=re.match(r'([0-9a-f]+)-([0-9a-f]+) (\S+) ',l)
    if m: V.append([int(m[1],16),int(m[2],16),m[3],0])
    elif l.startswith('Rss:'): V[-1][3]=int(l.split()[1])/1024
M=2**20
G=collections.OrderedDict()
for a,b,p,r in V:
    if p[1]=='w' and p[3]=='p':
        g=G.setdefault(a>>30,[0,0,0,a,set()]); g[0]+=(b-a)/M; g[1]+=1; g[2]+=r; g[4].add(p[:3])
last=None
for k,g in G.items():
    if g[0]>=1: print('%#014x start+%.0fGiB %8.1f MiB %4d maps rss %7.1f %s'%(g[3],k-(k>>10<<10),g[0],g[1],g[2],','.join(g[4])))
# what surrounds the big reservations
for a,b,p,r in V:
    if b-a>=2**33: print('reserve %#x-%#x %s %.1f GiB'%(a,b,p,(b-a)/2**30))
