cd /home/user/workspace/repos/pin102; B=/home/user/workspace/repo/.amp/in/orb-backup/clock
nix build .#linux -L > /tmp/l102b.log 2>&1 || echo BUILD FAILED
cp --no-preserve=mode result/vmlinux.wasm $B/vmlinux-102f.wasm; echo built
for n in $(nix eval --json .#checks.x86_64-linux --apply builtins.attrNames 2>/dev/null | tr -d '[]"' | tr ',' '\n' | grep -E '^(basic-init-check|kselftests-check|ltp-check|lowland-check|runner-check|browser-tests-check-(chromium|firefox|webkit)|busybox-check|rust-smoke-check)'); do nix build .#checks.x86_64-linux.$n --no-link -L > /tmp/f102-$n.log 2>&1 && echo "ok $n" || echo "FAIL $n"; done
echo FINAL DONE
