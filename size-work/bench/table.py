import sys, statistics as s, collections
d = collections.defaultdict(lambda: collections.defaultdict(list)); ks = []; ms = []
for l in open("/tmp/b/results.tsv"):
    k, i, m, v, u = l.rstrip("\n").split("\t")
    if m == "done": continue
    k = k.replace("own-", ""); m = f"{m} {u}"
    if k not in ks: ks.append(k)
    if m not in ms: ms.append(m)
    d[k][m].append(float(v))
print("| | " + " | ".join(ks) + " |\n|" + "---|" * (len(ks) + 1))
for m in ms: print(f"| {m} | " + " | ".join(f"{s.median(d[k][m]):.3g} [{min(d[k][m]):.3g}-{max(d[k][m]):.3g}] n{len(d[k][m])}" if d[k][m] else "-" for k in ks) + " |")
