#!/usr/bin/env python3
"""Prints success rates and causes, weighted by dependents. usage: summary.py ROOT"""
import collections, json, pathlib, sys
root = pathlib.Path(sys.argv[1]); d = json.loads((root / "meta/packages.json").read_text()); info, top = d["info"], d["top"]
base = json.loads((root / "classes-base.json").read_text()); beneath = json.loads((root / "classes-beneath.json").read_text())
def table(names, title):
    done = [n for n in names if n in base]; ok = [n for n in done if base[n]["cls"] == "ok"]
    print(f"\n{title}: {len(ok)} of {len(done)} build ({100 * len(ok) / max(1, len(done)):.0f}%); {len(names) - len(done)} not tried")
    by = collections.defaultdict(list)
    for n in done:
        if base[n]["cls"] != "ok": by[base[n]["cls"]].append(n)
    for c, ns in sorted(by.items(), key=lambda x: -sum(info[n]["dependents"] for n in x[1])):
        under = [n for n in ns if beneath.get(n, {}).get("cls") == "ok"]
        print(f"{c:30} {len(ns):3}  dependents {sum(info[n]['dependents'] for n in ns):5}  builds once stubbed {len(under):3}  " + " ".join(f"{n}({info[n]['dependents']})" for n in sorted(ns, key=lambda n: -info[n]["dependents"])))
table(top, "Top packages"); table(d["helpers"], "Their dependencies")
under = collections.Counter(v["cls"] for v in beneath.values()); print("\nbeneath:", dict(under))
for n, v in sorted(beneath.items(), key=lambda x: x[1]["cls"]):
    if v["cls"] != "ok": print(f"  {n:16} {base.get(n, {}).get('cls', '?'):22} -> {v['cls']:22} {v['evidence'][:140]}")
