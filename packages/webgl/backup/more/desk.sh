export AGENT_BROWSER_SESSION=gl
agent-browser open "http://localhost:8090/?${Q:-}" >/dev/null; sleep 5
agent-browser eval 'void compositor("glmark2-es2-wayland --data-path /tmp/wayland/glmark2 -s 480x360 --swap-mode fifo -b jellyfish:duration=200 & sleep 2; weston-simple-shm & sleep 1; es2gears-wayland & sleep 1; es2gears-wayland"); 1' >/dev/null
sleep 9
drag() { agent-browser mouse move $1 $2; sleep .3; agent-browser mouse down; sleep .3; agent-browser mouse move $((($1+$3)/2)) $((($2+$4)/2)); sleep .3; agent-browser mouse move $3 $4; sleep .3; agent-browser mouse up; sleep .5; }
drag 150 200 1050 220 >/dev/null; drag 150 200 1000 520 >/dev/null
agent-browser eval 'const f=lg.frames,t=performance.now(); new Promise(r=>setTimeout(()=>r(((lg.frames-f)*1000/(performance.now()-t)).toFixed(1)+" fps, "+lg.resources.size+" resources"),5000))'
agent-browser screenshot $PWD/.amp/in/artifacts/wayland-desktop.png
