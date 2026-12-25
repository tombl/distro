import collections, statistics as s
d = collections.defaultdict(dict)
for l in open("/tmp/b/results.tsv"):
    k, i, m, v, u = l.rstrip("\n").split("\t"); d[(m + " " + u)].setdefault(k, {})[i] = float(v)
for m, ks in d.items():
    if m.startswith("done"): continue
    b = ks["origin-wasm"]; print(f"{m:22}", "base %.4g [%.4g-%.4g]" % (s.median(b.values()), min(b.values()), max(b.values())))
    for k, v in ks.items():
        if k == "origin-wasm": continue
        r = [100 * (v[i] / b[i] - 1) for i in v if i in b]
        print(f"   {k:28} {s.median(v.values()):8.4g} [{min(v.values()):.4g}-{max(v.values()):.4g}]  paired {s.median(r):+5.1f}%  ({sum(x < 0 for x in r)}/{len(r)} lower)")
