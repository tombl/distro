#!/bin/sh
cd /home/user/workspace/repo/.amp/in/orb-backup/guest && mkdir -p bin
H=$(nix build --no-link --print-out-paths ../../../..#linux.headers 2>/dev/null)
nix develop ../../../..#sdk -c sh -c "for f in *.c; do \$CC -w -O2 -I$H/include -o bin/\${f%.c} \$f || exit 1; done" 2>&1 | grep -v -i trust; ls -la bin
