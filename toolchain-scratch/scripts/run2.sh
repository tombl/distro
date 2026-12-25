#!/usr/bin/env bash
# Services restart when their command exits, so this one ends in sleep. Stop it by hand.
B=/home/user/workspace/repo/.amp/in/orb-backup
echo "BEGIN $(date -u +%T)" >> /tmp/confirm2.log
bash $B/maps-focus.sh 24 >> /tmp/confirm2.log 2>&1; echo "CONFIRMED $(date -u +%T)" >> /tmp/confirm2.log
bash $B/lite2.sh >> /tmp/lite2b.log 2>&1
sleep infinity
