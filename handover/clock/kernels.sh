set -e
cd /home/user/workspace/repos; [ -d linux-wasm ] || git -C linux worktree add -q -f --detach ../linux-wasm origin/wasm
cd /home/user/workspace/repo
for b in wasm timer-thread clock-f64; do
  nix develop .#linux -c bash -c 'cd ../repos/linux-'$b' && hostcc=$(echo "$buildPhase" | grep -o "/nix/store/[^ ]*clang/bin/clang\|/nix/store/[^ ]*/bin/clang" | head -1) && export SOURCE_DATE_EPOCH=0 && make -j4 HOSTCC=$hostcc defconfig >/dev/null && make -j4 HOSTCC=$hostcc vmlinux.wasm 2>&1 | tail -n 3'
  cp ../repos/linux-$b/vmlinux.wasm .amp/in/orb-backup/clock/vmlinux-$b.wasm; echo "built $b $(date +%T)"
done
echo KERNELS DONE
