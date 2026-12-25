#!/usr/bin/env bash
set -eu
cd /home/user/workspace/repo/.amp/in/orb-backup/bench; mkdir -p /tmp/bench/root
$CC -O2 -pthread -static init.c -o /tmp/bench/root/init
cd /tmp/bench/root && find . > /dev/null; python3 /home/user/workspace/repo/.amp/in/orb-backup/bench/newc.py /tmp/bench/root/init > /tmp/bench/bench.cpio
