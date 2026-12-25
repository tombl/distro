#!/bin/bash
# usage: ab.sh <case> <rounds>: alternates main and this change
for i in $(seq $2); do for r in main repo; do [ $((i%2)) = 0 ] && r=$([ $r = main ] && echo repo || echo main); ROOT=/home/user/workspace/$r $(cat /tmp/node-path) --liftoff-only node.mjs "$1" | tr '|' '\n' | grep -o 'all.*' | sed "s/^/$r /"; done; done
