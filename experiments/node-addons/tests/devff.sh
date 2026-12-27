#!/bin/sh
# devff.sh ROUNDS: `vite dev` in Firefox, 8 GB and six cores at most
B=/work; exec systemd-run --user --scope --collect -q --nice=10 -p MemoryMax=8G -p MemorySwapMax=0 -p RuntimeMaxSec=${M:-540} env HOME=$B/ff/home FF=/nix/store/29ha7phcvwmx0mvqlb34f1rlfw2yc5kj-playwright-firefox/firefox/firefox taskset -c ${CPU:-12-17} node $B/ff/dev-ff.mjs $B/roots/lowland ${IMG:-$B/ff/app.erofs} ~/lowland-node-build/ff/pw/package/index.mjs $1
