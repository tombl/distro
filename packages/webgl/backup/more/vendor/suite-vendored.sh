# everything, in Chromium; glmark2 last, read with: suite.sh result
export AGENT_BROWSER_SESSION=gl
if [ "$1" = result ]; then agent-browser eval 'document.querySelector("#log").textContent' | sed 's/\\n/\n/g' > /tmp/suite-vendored.txt; grep -v "GL_\|===\|Validation\|EGL_STATS" /tmp/suite-vendored.txt; grep -o "Validation: .*" /tmp/suite-vendored.txt | sort | uniq -c; exit; fi
agent-browser open "http://localhost:8091/?bare&vsync=0" >/dev/null; sleep 4
agent-browser eval 'void (async()=>{ await run("bench"); await run("isolation"); for (const n of ["1","2","4"]) await run("share","",[n,"500"]); await run("es2gears","WIDTH=300,HEIGHT=300,FRAMES=4000"); await run("es2gears","WIDTH=1280,HEIGHT=720,FRAMES=900"); await unpack("glmark2.tar","/tmp/glmark2"); await run("glmark2-es2","",["--validate"]); })(); 1' >/dev/null
