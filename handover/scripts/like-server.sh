#!/bin/bash
export HOME=/tmp/like
exec /usr/local/bin/node --jitless --require /home/user/workspace/repo/.amp/in/orb-backup/like-guest-node.cjs /usr/lib/code/out/server-main.js --host 127.0.0.1 --port 9888 --without-connection-token --accept-server-license-terms --server-data-dir /tmp/like
