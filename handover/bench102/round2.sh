D=/home/user/workspace/repo/.amp/in/orb-backup/bench102; export IMAGE=/home/user/workspace/repos/bench-image
cd /home/user/workspace/repos/bench102; nix build .#linux --out-link ../k-base -L > /tmp/k-base.log 2>&1 || { echo BASE FAILED; exit 1; }
nix run .#artifacts > /tmp/art102.log 2>&1; nix develop -c sh -c "pnpm install --offline --frozen-lockfile; pnpm --filter lowland build" > /tmp/b102.log 2>&1 || { echo JS FAILED; exit 1; }
cd ../pin102; nix build .#linux --out-link ../k-new -L > /tmp/k-new.log 2>&1 || { echo NEW FAILED; exit 1; }
for k in base new; do rm -f $D/vmlinux-$k.wasm; cp --no-preserve=mode ../k-$k/vmlinux.wasm $D/vmlinux-$k.wasm; strings $D/vmlinux-$k.wasm | grep -m1 -o "#[0-9a-f]* SMP.*"; done
sed -i 's/const REV = {.*};/const REV = { base: "#396bee58", new: "#e423d68d" };/' $D/run.mjs
cd ../bench102; rm -f /tmp/bench102.jsonl
for e in chromium firefox webkit; do nix develop .#checks.x86_64-linux.browser-tests-check-$e -c true; done
echo TIMING
for e in node chromium firefox webkit; do s=$e; [ $e = node ] && s=chromium; nix develop .#checks.x86_64-linux.browser-tests-check-$s -c node $D/run.mjs $e 10 ${MODE:-short}; done
for e in node chromium; do nix develop .#checks.x86_64-linux.browser-tests-check-chromium -c node $D/run.mjs $e $([ $e = node ] && echo 12 || echo 8) late; done
echo ROUND2 DONE
