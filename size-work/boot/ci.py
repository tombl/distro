import json, random, statistics as s
random.seed(1)
for name, f in (("run 2 (30 rounds)", "/tmp/b/boot.jsonl"), ("run 1 (rounds 3-19)", "/tmp/b/boot-first.jsonl")):
    r = [json.loads(l) for l in open(f)]; lo = 0 if "30" in name else 3
    for e in ("node", "chromium"):
        b = {x["i"]: x["ready"] for x in r if x["engine"] == e and x["kernel"] == "origin-wasm"}
        for k in ("dev-gpu", "dev-input", "dev-usb", "dev-bluetooth", "dev-all4"):
            p = [x["ready"] - b[x["i"]] for x in r if x["engine"] == e and x["kernel"] == k and x["i"] >= lo]
            m = sorted(s.median(random.choices(p, k=len(p))) for _ in range(5000))
            print(f"{name} {e:9}{k:14} median paired diff {s.median(p):+5.0f}  95% CI {m[125]:+.0f}..{m[4875]:+.0f}  n={len(p)}")
