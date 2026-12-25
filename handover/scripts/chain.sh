#!/bin/bash
# start both.sh once risky.sh is finished
while [ ! -e /tmp/results/risky.done ]; do sleep 2; done
exec /home/user/workspace/repo/.amp/in/orb-backup/both.sh
