cd /home/user/workspace/wt/distroreset && pnpm install --frozen-lockfile --prefer-offline 2>&1 | tail -1; cp /home/user/workspace/wt/distro/packages/lowland/agent.img packages/lowland/; pnpm --filter=lowland build 2>&1 | grep -E 'error|TS'
cp /home/user/workspace/kernels/reset.wasm /home/user/workspace/wt/distroreset/packages/lowland/vmlinux.wasm
run() { for i in $(seq $4); do timeout 60 node /home/user/workspace/repo/.amp/in/orb-backup/disks.mjs /home/user/workspace/wt/$1 $2 $3 2>&1 | grep -E 'RESULT|Error' | sed "s/^/$5 extra=$2 /"; done; }
cp /home/user/workspace/kernels/base.wasm /home/user/workspace/wt/distro/packages/lowland/vmlinux.wasm; run distro 200 1 1 base
cp /home/user/workspace/kernels/disks.wasm /home/user/workspace/wt/distro/packages/lowland/vmlinux.wasm; run distro 200 1 1 disks
for r in 1 2 3 4 5; do
cp /home/user/workspace/kernels/base.wasm /home/user/workspace/wt/distro/packages/lowland/vmlinux.wasm; run distro 0 1 1 base; run distroreset 0 1 1 reset
done
for r in 1 2 3; do run distro 100 1 1 base; run distroreset 100 1 1 reset; done
echo done
