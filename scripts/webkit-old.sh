#!/usr/bin/env bash
# usage: webkit-old.sh <kernel> <distro checkout> <pages> <guests>   WebKit 26.4 (Playwright 1.59.1)
k=$1 d=$2; shift 2
S=/home/user/workspace/repo/.amp/in/orb-backup
cp /home/user/workspace/kernels/$k.wasm $d/packages/lowland/vmlinux.wasm
cd /home/user/workspace/repo
nix develop .#checks.x86_64-linux.lowland-check-tests-integration -c bash -c 'cd "$1"; pnpm --filter=lowland build' _ "$d" >/tmp/wk-build.log 2>&1 || { cat /tmp/wk-build.log; exit 9; }
exec nix develop .#checks.x86_64-linux.browser-tests-check-webkit -c bash -c 'export PLAYWRIGHT_BROWSERS_PATH=$(readlink -f "$1/webkit-1.59"); export HOME=$(mktemp -d) __EGL_VENDOR_LIBRARY_FILENAMES=/nix/store/ind838l07r4zgccwhl0vmg45z94vs0fj-mesa-26.0.5/share/glvnd/egl_vendor.d/50_mesa.json LIBGL_DRIVERS_PATH=/nix/store/ind838l07r4zgccwhl0vmg45z94vs0fj-mesa-26.0.5/lib/dri; node "$1/reopen-old.mjs" "$2" "$1/pw159/node_modules/playwright-core" "$3" "$4"' _ "$S" "$d" "$@"
