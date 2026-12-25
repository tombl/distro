#!/bin/sh
# fixed run, then a mutation that keeps the copy in memory only
S=.amp/in/orb-backup/spec-run.sh; f=apps/site/service-worker.js
sh $S fixed2
cp $f /tmp/sw.bak
python3 - <<'P'
p='apps/site/service-worker.js'; s=open(p).read()
s=s.replace('const kept = new Set();','const kept = new Set(); const mem = new Map();')
s=s.replace('await (await caches.open(build)).put(url, response);','mem.set(url, response);')
s=s.replace('await caches.match(url.href).catch(() => {})','mem.get(url.href)?.clone()')
assert s.count('mem')==4, s.count('mem')
open(p,'w').write(s)
P
sh $S memonly; cp /tmp/sw.bak $f; git status --short
