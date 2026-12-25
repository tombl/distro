#!/bin/bash
# The guest row, in the workspace harness: guest-measure.sh ENGINE
AGENT_BROWSER_NAMESPACE=vsc agent-browser --session base close >/dev/null 2>&1
[ "${1:-chromium}" = chromium ] && export CHROME=$(ls -d ~/.agent-browser/browsers/chrome-*/chrome | tail -1)
cd /home/user/workspace/wt-node
COMMAND="${COMMAND:-cd project; code .}" node experiments/code/measure.mjs ${1:-chromium} http://localhost:5590/
