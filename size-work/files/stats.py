import collections, statistics as s, sys
from scipy.stats import wilcoxon
d = collections.defaultdict(dict)
for l in open(sys.argv[1]):
    k, i, m, v = l.split(); d[k, int(i)][m] = float(v)
rounds = sorted(i for k, i in d if k == "x-today" and ("x-today-oz", i) in d)
f = {"warm (median of 5)": lambda r: s.median(r[f"files{j}"] for j in range(1, 6)), "cold (first)": lambda r: r["files0"]}
print(len(rounds), "pairs")
for name, g in f.items():
    a = [g(d["x-today", i]) for i in rounds]; b = [g(d["x-today-oz", i]) for i in rounds]
    p = [100 * (y / x - 1) for x, y in zip(a, b)]; q = sorted(p)
    n = len(p); walsh = sorted((p[i] + p[j]) / 2 for i in range(n) for j in range(i, n))
    import math; W = n * (n + 1) / 4 - 1.96 * math.sqrt(n * (n + 1) * (2 * n + 1) / 24); c = max(0, int(W))
    print(f"{name}: without {s.median(a):.4f} [{min(a):.4f}-{max(a):.4f}]  with {s.median(b):.4f} [{min(b):.4f}-{max(b):.4f}]  median paired {s.median(p):+.2f}% [{q[0]:+.1f}..{q[-1]:+.1f}], HL {s.median(walsh):+.2f}% 95% CI [{walsh[c]:+.2f}, {walsh[-1 - c]:+.2f}], slower {sum(x > 0 for x in p)}/{n}, Wilcoxon p={wilcoxon(p).pvalue:.2g}")
