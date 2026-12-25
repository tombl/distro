#!/bin/bash
# REPO=~/distro browser/setup.sh: write browser/env, with the browsers and the machine that REPO pins
set -e; cd "$(dirname "$0")"; : "${REPO:?set it to a tombl/distro checkout}"
cat "$(nix build --impure -f env.nix --no-link --print-out-paths)" >env
