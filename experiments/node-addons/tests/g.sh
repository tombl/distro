#!/bin/sh
exec systemd-run --user --scope --collect -q --nice=10 -p MemoryMax=8G -p MemorySwapMax=0 -p RuntimeMaxSec=${M:-300} taskset -c ${CPU:-12-17} node /work/scripts/g.mjs "$@"
