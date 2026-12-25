cd /home/user/workspace/repo
W=/home/user/src/renderer-test
amp orb service start rtest --command "env PORT=8101 node $W/webgl/demo/serve.mjs $W/www /home/user/src/rootfs" >/dev/null 2>&1
for i in $(seq 30); do curl -sf -o /dev/null http://localhost:8101/ && break; sleep 1; done
curl -s http://localhost:8101/lowland/vmlinux.wasm | sha256sum; curl -s http://localhost:8101/lowland/dist/devices/gpu.js | grep -c timelines
timeout 240 node .amp/in/orb-backup/today.mjs 8101 replies; echo "exit $?"
echo "=== vsync"; timeout 240 node .amp/in/orb-backup/vsync.mjs 8101; echo "exit $?"
amp orb service stop rtest >/dev/null 2>&1
