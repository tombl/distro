#!/usr/bin/env bash
# [ENGINE=chromium|firefox|webkit] stat.sh KIND ARM WORKLOAD ITERS CPUSET -> one JSON line: iteration times plus user-mode counters over the warm iterations (P-cores)
cd /var/tmp/2026-12-22-fork/bench; D=$(mktemp -d /tmp/ps.XXXX); mkfifo $D/ctl $D/ack; p() { printf 'cpu_core/%s/u,' "$@"; }
EV=$(p instructions cycles icache_data.stalls icache_tag.stalls frontend_retired.l1i_miss l2_rqsts.code_rd_miss itlb_misses.walk_completed); EV=${EV%,}
R="node ${NODEFLAGS:-} run.mjs cpio/$1.$2.cpio $3 $4 $D"; [ -z "${ENGINE:-}" ] || { export CTL=$D; R="node browser.mjs $ENGINE $3 $4 ${CPUS:-1} $1.$2.cpio"; }
timeout 110 taskset -c $5 perf stat -D -1 --control fifo:$D/ctl,$D/ack -x, -o $D/o -e $EV $R > $D/j 2>$D/e
python3 -I - $D $1 $2 $3 "${TAG:-}" <<'P'
import json,sys
d,k,a,w,tag=sys.argv[1:]
try: j=json.loads(open(d+'/j').read().strip().split('\n')[-1])
except Exception: j=dict(ok=False,ms=[],log=open(d+'/e').read()[-300:])
c={}
for l in open(d+'/o'):
  f=l.split(',')
  if len(f)>4 and f[0].isdigit(): c[f[2].split('/')[1]]=int(f[0]); c['run%']=min(c.get('run%',100),float(f[4]))
j.update(kind=k,arm=a,w=w,c=c,tag=tag); print(json.dumps(j))
P
rm -rf $D
