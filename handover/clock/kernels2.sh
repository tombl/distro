cd /home/user/workspace/repo
while ! grep -q "CMP DONE" /tmp/cmp.log; do sleep 3; done
for b in u u101 u102; do
  nix develop .#linux -c bash -c 'set -e; cd ../repos/linux-'$b'; cp ../linux-wasm/.config . ; hostcc=$(echo "$buildPhase" | grep -o "/nix/store/[^ ]*/bin/clang" | head -1); make -j4 HOSTCC=$hostcc olddefconfig >/dev/null; make -j4 HOSTCC=$hostcc vmlinux.wasm 2>&1 | grep -E "error|warning: |WASM|LD" | tail -n 5'
  cp ../repos/linux-$b/vmlinux.wasm .amp/in/orb-backup/clock/vmlinux-$b.wasm && echo "built $b $(date +%T)"
done
echo KERNELS2 DONE
r() { nix develop .#checks.x86_64-linux.browser-tests-check-$1 -c timeout 900 node .amp/in/orb-backup/clock/e2e.mjs $2 perf $3; }
A="wasm+host-new u+host-new u101+host-usec u102+host-new clock-f64+host-usec"; R="clock-f64+host-usec u102+host-new u101+host-usec u+host-new wasm+host-new"
for e in chromium firefox webkit; do r $e $e "$A $R $A $R $A $R"; done; r chromium node "$A $R $A $R $A $R"
echo ALL2 DONE
