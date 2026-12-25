# builds both checkouts with their kernels, and links the image
S=/home/user/workspace/repo/.amp/in/orb-backup/webkit-hang W=/home/user/workspace/wt K=/home/user/workspace/kernels
ln -sfn /nix/store/5wnmqg5f5k4lkvgbjqa4a4qwzy1vwyj4-busy-rootfs.erofs $S/img-erofs
for x in "main698 distro" "fix698 distro109"; do set -- $x
cp $K/$1.wasm $W/$2/packages/lowland/vmlinux.wasm; (cd $W/$2 && pnpm install --frozen-lockfile --offline | tail -1; pnpm --filter=lowland build >/tmp/b-$2.log 2>&1 || cat /tmp/b-$2.log); find $W/$2/packages/lowland/dist -name 'vmlinux*' -o -name 'agent*img' | xargs sha256sum; done
grep -c next_wait_ms $W/distro/packages/lowland/dist/machine/*.js $W/distro109/packages/lowland/dist/machine/*.js | grep -v ':0'
