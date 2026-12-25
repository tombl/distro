. .amp/in/orb-backup/env.sh; packages/webgl/build.sh >/tmp/b.log 2>&1 || { tail /tmp/b.log; exit 1; }
packages/webgl/demo/build.sh || exit 1
URL='http://localhost:8090/?vsync=0' .amp/in/orb-backup/browse.sh 45 'for (const n of [1,2,4]) await run("share","",[""+n,"300"]); await new Promise(r=>setTimeout(r,300)); document.querySelector("#log").textContent+=JSON.stringify({switches:lg.switches,resources:[...lg.resources.keys()]})'
