# the option A tests on main ea113ba, without linux#169 and the host half; restores the branch after
cd /home/user/workspace/repo; f=$(git rev-parse fix/interrupt-user-mode)
git checkout -q --detach ea113ba && git checkout -q $f -- packages/browser-tests packages/lowland/src/guest/agent.test.ts
nix run .#artifacts >/dev/null 2>&1; nix develop -c pnpm -r build >/dev/null 2>&1
strings packages/lowland/vmlinux.wasm | grep -m1 -o '#[0-9a-f]\{8\}'; grep -c end_worker packages/lowland/src/machine/boot.ts
nix develop .#checks.x86_64-linux.lowland-check-tests-integration -c sh -c 'cd packages/lowland && node --test --test-name-pattern="powers off|answers while|signals end" src/guest/agent.test.ts' 2>&1 | grep -E '^(✔|✖)|timed out'
for e in chromium firefox webkit; do echo "== $e"; sh .amp/in/orb-backup/repro/spec.sh $e kill-busy.spec.js --timeout=60000 > /tmp/optA-main-$e.log 2>&1; echo "exit $?"; grep -E 'passed|failed|Test timeout|›' /tmp/optA-main-$e.log | sort | uniq -c | head -12; done
git checkout -q -f fix/interrupt-user-mode
nix run .#artifacts >/dev/null 2>&1; nix develop -c pnpm -r build >/dev/null 2>&1
strings packages/lowland/vmlinux.wasm | grep -m1 -o '#[0-9a-f]\{8\}'; git log --oneline -1
echo MAIN DONE
