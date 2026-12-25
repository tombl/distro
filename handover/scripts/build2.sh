#!/bin/bash
# build both pinned kernels, one after the other, and keep them with GC roots
cd /home/user/workspace; rm -f /tmp/logs/build2.done
for w in 74 wasm; do nix build ./distro-$w#linux -o /home/user/workspace/.k$w -L >/tmp/logs/k$w.log 2>&1; echo "$w $?" >>/tmp/logs/build2.done; done; exec sleep infinity
