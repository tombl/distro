import json,sys,statistics as S
r=[json.loads(l) for l in open(sys.argv[1]) if l.startswith("{")]
for k in ("g2h","h2g","g2g"):
  print(k,*(f"{w}: {S.median(v):.1f} ({min(v):.1f}-{max(v):.1f}) n={len(v)}" for w in ("main","pr") for v in [[x[k] for x in r if x["label"]==w]]))
