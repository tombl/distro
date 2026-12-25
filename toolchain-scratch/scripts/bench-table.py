import re,collections,statistics as st,sys
d=collections.defaultdict(lambda:collections.defaultdict(list)); cap=collections.defaultdict(set); o=[]
for f in sys.argv[1:]:
  for l in open(f):
    m=re.match(r'distro-(\S+) BENCH threads=(\d) size=(\S+) (?:ns|ms)=([\d.]+)',l)
    if m:
        k=(m[2],m[3]); o.append(k) if k not in o else 0; d[k][m[1]].append(float(m[4]))
    elif 'CAPACITY' in l or 'MOVES' in l: cap[l.split()[0]].add(l.split(' ',1)[1].strip())
for k in o:
    a,b=d[k]['base'],d[k]['maps']; print(k,f'old {st.median(a):.4g} [{min(a):g}-{max(a):g}] new {st.median(b):.4g} [{min(b):g}-{max(b):g}] {(st.median(b)/st.median(a)-1)*100:+.0f}% n={len(a)},{len(b)}')
for k in cap: print(k,sorted(cap[k]))
