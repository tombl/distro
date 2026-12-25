set -e
pnpm install --offline --frozen-lockfile >/tmp/pi.log 2>&1 || tail -5 /tmp/pi.log
cd packages/lowland
cp -f /nix/store/p60zbf36i3kmcvfa4ksz7p2vk58qcnba-linux-guest-agent.cpio agent.cpio 2>/dev/null || true
ls -la agent.cpio || true
pnpm check 2>&1 | tail -15
for k in /nix/store/flpmzbzzrk0jxf154vlyqfk9ys5l0z6y-linux-0.0.0 /nix/store/zgcrjxfasqz5d22mz9fawqdpz8kimwq0-linux-0.0.0; do cp -f $k/vmlinux.wasm vmlinux.wasm; chmod +w vmlinux.wasm; echo "== $k"; timeout 60 node --test --test-name-pattern='waiting watcher' src/guest/filesystem.test.ts 2>&1 | head -45 || true; done
