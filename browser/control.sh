#!/bin/bash
# REPO=~/distro browser/control.sh: a disk whose test exits 3 must be reported as "fail" in every engine
cd "$(dirname "$0")"; . ./env; disk=$(nix build --impure -f control.nix --no-link --print-out-paths) || exit
for engine in ${ENGINES:-chromium firefox webkit}; do "$NODE" run.mjs $engine 2 60 "$disk" 2>&1 | tail -1; done
