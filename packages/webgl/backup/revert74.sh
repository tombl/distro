unset LD_LIBRARY_PATH
for k in revert74 replies; do
  echo "===== $k"
  amp orb service start today --command "env PORT=8100 node /home/user/workspace/distro-gles/packages/webgl/demo/serve.mjs /home/user/src/kernels/www-$k /home/user/src/rootfs" >/dev/null 2>&1
  for i in $(seq 30); do curl -sf -o /dev/null http://localhost:8100/ && break; sleep 1; done
  curl -s http://localhost:8100/vmlinux.wasm | sha256sum; sha256sum < /home/user/src/kernels/$k.wasm
  timeout 240 node .amp/in/orb-backup/today.mjs 8100 replies; echo "exit $?"
  amp orb service stop today >/dev/null 2>&1; sleep 2
done
