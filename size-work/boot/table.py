import json, statistics as s, sys
skip = int(sys.argv[1]) if len(sys.argv) > 1 else 0
r = [json.loads(l) for l in open("/tmp/b/boot.jsonl")]; print("errors", sum("error" in x for x in r), "kernels", {x.get("release") for x in r})
for e in ("node", "chromium"):
    base = {x["i"]: x["ready"] for x in r if x["engine"] == e and x["kernel"] == "origin-wasm" and "ready" in x}
    for k in dict.fromkeys(x["kernel"] for x in r):
        d = {x["i"]: x["ready"] for x in r if x["engine"] == e and x["kernel"] == k and "ready" in x and x["i"] >= skip}
        v = sorted(d.values())
        if len(v) < 2: continue
        q = s.quantiles(v, n=4); p = [d[i] - base[i] for i in d if i in base]
        print(f"{e:9} {k:14} n={len(v)} median {s.median(v):6.0f} ms  min-max {v[0]:.0f}-{v[-1]:.0f}  IQR {q[0]:.0f}-{q[2]:.0f}  paired diff {s.median(p):+.0f}")
