cd /home/user/workspace/repo
while ! grep -q "ALL2 DONE" /tmp/k2.log; do sleep 3; done
a=wasm+host-main b=wasm+host-new
nix develop .#checks.x86_64-linux.browser-tests-check-webkit -c timeout 1500 node .amp/in/orb-backup/clock/e2e.mjs webkit work $a $b $b $a $b $a $a $b $a $b $b $a $b $a $a $b $a $b $b $a $b $a $a $b
echo RECHECK DONE
