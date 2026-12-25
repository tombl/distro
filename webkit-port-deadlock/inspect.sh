#!/bin/bash
# inspect.sh <log> <command...>: run it, and look inside the page if it gets stuck.
log=$1; shift; : > $log; KEEP=45 "$@" >> $log 2>&1 & P=$!
while kill -0 $P 2>/dev/null; do sleep 1; if grep -q STUCK $log; then pid=$(sed -n 's/.*STUCK.*pid \([0-9]*\).*/\1/p' $log)
 sudo ${GDB:-gdb} -p $pid -batch -nx -x $(dirname $0)/inspect.py 2>&1 | grep -E 'LOCK|rror' >> $log; kill $P; break; fi; done; wait $P 2>/dev/null
pkill -x WPEWebProcess; pkill -x MiniBrowser; grep -v Skipping $log
