# summarises ab.sh output: quartiles, share of fast runs, and how long the second thread runs on after the first
import sys,re,statistics as s
d={}
for l in open(sys.argv[1]):
    m=re.match(r'(\S+) all (\d+) .*?main (\d+)-(\d+).*thread (\d+)-(\d+)',l)
    if m: d.setdefault(m[1],[]).append([int(x) for x in m.groups()[1:]])
for k,v in d.items():
    a=sorted(x[0] for x in v); slow=[x for x in v if x[0]>1700]
    print(f"{k:9} n={len(a):3} median {s.median(a):.0f} [{a[0]}..{a[-1]}] fast {len(a)-len(slow)}  slow runs: median {s.median([x[0] for x in slow]) if slow else 0:.0f}, first thread takes {s.median([x[2]-x[1] for x in slow]) if slow else 0:.0f}, second {s.median([x[4]-x[3] for x in slow]) if slow else 0:.0f}")
