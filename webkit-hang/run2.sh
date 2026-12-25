#!/usr/bin/env bash
cd /home/user/workspace/repo
exec nix develop .#checks.x86_64-linux.browser-tests-check-webkit -c bash -c 'export HOME=$(mktemp -d) PATH=/nix/store/5dhjmibn7i9v9ydmgr9rzvkdaivm3d63-gdb-18.1/bin:$PATH; cd .amp/in/orb-backup/webkit-hang; exec node hang2.mjs "$@"' _ "$@"
