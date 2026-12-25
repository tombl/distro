cd /home/user/workspace/repo; unset LD_LIBRARY_PATH; W=/home/user/src/renderer-test
for c in "www-old plain" "www plain" "www rings"; do set -- $c
  echo "=================== device=$1 guest=$2"
  amp orb service start rtest --command "env PORT=8101 node $W/webgl/demo/serve.mjs $W/$1 /home/user/src/rootfs" >/dev/null 2>&1
  for i in $(seq 30); do curl -sf -o /dev/null http://localhost:8101/ && break; sleep 1; done
  timeout 200 node .amp/in/orb-backup/vsync.mjs 8101 $2 2>&1 | grep -v '^info\|^EGL_V\|^OpenGL ES'; amp orb service stop rtest >/dev/null 2>&1; sleep 2
done; echo ALLDONE
