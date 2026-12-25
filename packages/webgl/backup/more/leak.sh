# Runs the leak test and its neighbours against the draft 3 worktree
export AGENT_BROWSER_SESSION=gl
agent-browser open "http://localhost:8094/?bare&vsync=0" >/dev/null; sleep 5
agent-browser eval 'void (async()=>{ for (const p of ["leak","leak","isolation"]) await run(p); for (const n of ["2","4"]) await run("share","",[n,"300"]); await run("bench"); })(); 1' >/dev/null; sleep ${1:-22}
agent-browser eval 'document.querySelector("#log").textContent' | sed 's/\\n/\n/g'
