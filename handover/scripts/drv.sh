#!/bin/bash
# drv.sh <store path>...: build store paths through their derivers in the check's closure ($DRV)
for p in "$@"; do [ -e "$p" ] || { d=$(nix-store -qR "$DRV" | grep "\.drv$" | while read x; do nix-store -q --outputs $x 2>/dev/null | grep -qx "$p" && echo $x && break; done); nix-store -r $d >/dev/null 2>&1; }; done
