#!/bin/bash
# the checks most likely to notice the second merge, on 7.4 only
rm -rf /tmp/results/risky*; export CHECKS="$(grep -E 'basic-init-check-(memfd|tmpfs-pages|proc-|ramfs|memory-abi|malloc|clone-memory|clone-proc|remote-memory|signal-exec|kernel-memory)|kselftests|rust|headers' /tmp/checks.txt | tr '\n' ' ')"
/home/user/workspace/repo/.amp/in/orb-backup/run-checks.sh /home/user/workspace/distro-74 risky; touch /tmp/results/risky.done; exec sleep infinity
