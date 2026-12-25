. .amp/in/orb-backup/env.sh; packages/webgl/build.sh >/tmp/b.log 2>&1 || { grep -A5 error /tmp/b.log; exit 1; }
packages/webgl/demo/build.sh 2>&1 | grep -A5 'error\|undefined'; packages/webgl/demo/build-kmscube.sh 2>&1 | grep -A5 'error:\|undefined'; true
