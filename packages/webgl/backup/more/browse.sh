#!/bin/bash
# browse.sh SECONDS JS: evaluates JS on a fresh demo page, without holding one long CDP call
export AGENT_BROWSER_SESSION=gl
agent-browser open "${URL:-http://localhost:8090/}" >/dev/null
for i in $(seq 40); do [ "$(agent-browser eval 'globalThis.ready===true')" = true ] && break; sleep 0.5; done
agent-browser eval "globalThis.done=null;(async()=>{ $2 })().then(v=>{done=JSON.stringify(v)??'ok'},e=>{done='ERR '+e.stack});1" >/dev/null
for i in $(seq $1); do r=$(agent-browser eval 'done'); [ "$r" != null ] && break; sleep 1; done
agent-browser eval 'document.querySelector("#log").textContent.replace(/EGL_STATS.*\n/g,"")' | sed 's/\\n/\n/g'
echo "result: $r"; agent-browser errors | tail -3
