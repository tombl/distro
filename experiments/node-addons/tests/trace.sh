#!/usr/bin/env bash
# trace.sh CPUS NAME LINE...: runs one.sh for each line in one guest
cd /work; cpu=$1 n=$2; shift 2; printf '%s\n' "$@" > t/trace/$n.list; MEM=2500M CPU=$cpu scripts/g.sh --cpus 2 --timeout ${T:-100} --share $PWD/t/trace=/t -- sh -c "while read -r l; do [ -n \"\$l\" ] && sh /t/one.sh \$l </dev/null; done < /t/$n.list" > out/trace-$n.log 2>&1
