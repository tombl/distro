# the remote-memory check, new and old test, alone and with every core busy
run() { ( cd $1; nix build .#checks.x86_64-linux.basic-init-check-remote-memory -L $3 > /tmp/rm-$2.log 2>&1 && echo "$2 pass" || echo "$2 FAIL $(grep -aE 'fail|FAIL|did not' /tmp/rm-$2.log | head -1)" ); }
W=/home/user/workspace/wt
for j in $(seq 80); do (while :; do :; done) & done
for i in 1 2 3 4; do run $W/drm new-busy-$i --rebuild; run $W/distro old-busy-$i --rebuild; done
kill $(jobs -p)
echo finished
