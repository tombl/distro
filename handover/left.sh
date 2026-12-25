#!/bin/sh
# waits, then reports how far the suite is
sleep ${1:-55}; date -u +%T; L=/home/user/workspace/repo/.amp/in/orb-backup/logs/flake3.log
grep -nE '^error|failed with exit|^END' $L | head; jq -r 'to_entries[]|"\(.key) \(.value)"' /tmp/checks3.json | while read n p; do [ -e "$p" ] || echo $n; done > /tmp/left.txt; wc -l < /tmp/left.txt; grep -oE '^[a-zA-Z0-9_.-]+> ' $L | uniq | tail -1
