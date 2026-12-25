S=/home/user/workspace/repo/.amp/in/orb-backup W=/home/user/workspace/wt K=/home/user/workspace/kernels
for d in distro distroreset; do (cd $W/$d && pnpm --filter=lowland build >/dev/null); done
cp $K/wasm.wasm $W/distro/packages/lowland/vmlinux.wasm; cp $K/reset2.wasm $W/distroreset/packages/lowland/vmlinux.wasm
for extra in 100 0; do for r in 1 2 3 4 5; do for d in distro distroreset; do
echo "$d extra=$extra $(timeout 60 node $S/disks.mjs $W/$d $extra 1 2>&1 | grep -E 'RESULT|Error')"; done; done; done
