"""compare-logs.py GUEST NATIVE: compares two .ninja_log files of one build graph."""
import sys
def read(p):
    r = {}
    for l in open(p):
        if l.startswith('#'): continue
        a, b, _, out, h = l.rstrip('\n').split('\t')
        r[out] = (int(a), int(b))
    return r
def kind(o):
    if o.endswith('.o'): return 'compile'
    if o.endswith('.a'): return 'archive'
    if o.startswith('bin/') : return 'link'
    return 'generate'
logs = [read(p) for p in sys.argv[1:3]]
for name, log in zip(('guest', 'native'), logs):
    print(name, 'steps', len(log), 'wall', max(b for a, b in log.values()) / 1000, 's, sum', sum(b - a for a, b in log.values()) / 1000)
g, n = logs
common = g.keys() & n.keys()
for k in ('compile', 'archive', 'generate', 'link'):
    s = [o for o in common if kind(o) == k]
    if not s: continue
    tg, tn = (sum(l[o][1] - l[o][0] for o in s) / 1000 for l in (g, n))
    ratios = sorted((g[o][1] - g[o][0]) / max(1, n[o][1] - n[o][0]) for o in s)
    print(f'{k:9} n={len(s):5} guest {tg:8.1f}s native {tn:8.1f}s ratio {tg / max(tn, .001):5.2f} median {ratios[len(ratios) // 2]:.2f} p95 {ratios[int(len(ratios) * .95)]:.2f}')
print('slowest in the guest:')
for o in sorted(common, key=lambda o: g[o][0] - g[o][1])[:12]:
    print(f'  {(g[o][1] - g[o][0]) / 1000:7.1f}s native {(n[o][1] - n[o][0]) / 1000:6.1f}s {o}')
