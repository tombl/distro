#!/bin/bash
# The real Terminal and view on this machine, with `code` on native Node.
export PATH=/home/user/workspace/wt-node/apps/site/node_modules/.bin:$PATH HOME=/tmp/codehome
cd /tmp/proj && exec node /home/user/workspace/wt-node/apps/site/scripts/native.ts --no-open terminal bash --norc
