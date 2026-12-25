#!/bin/bash
# bench.sh <run cmd> <wait text> <js file>: opens the demo with a command, waits for the text in the guest log, runs JS
export AGENT_BROWSER_SESSION=gui
agent-browser open "http://localhost:8090/?run=$(node -p 'encodeURIComponent(process.argv[1])' "$1")" >/dev/null
for i in $(seq 60); do sleep 0.5; [ "$(agent-browser eval "demo.log.includes(\"\n$2\")")" = true ] && break; done
sleep 1; agent-browser eval "$(cat $3)"
