#!/usr/bin/env bash
cd /work; cpu=$1 n=$2; shift 2; printf '%s\n' "$@" > t/trace/$n.list; MEM=2500M CPU=$cpu scripts/g.sh --cpus 2 --timeout ${T:-75} --env NODE_OPTIONS=--require=/hook/ports.cjs --share $PWD/hook=/hook --share $PWD/probe=/usr/lib/node --share $PWD/t/trace=/t -- sh -c "while read -r l; do [ -n \"\$l\" ] && sh /t/two.sh \$l </dev/null; done < /t/$n.list" > out/probe-$n.log 2>&1
