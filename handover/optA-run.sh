cd /home/user/workspace/repo
nix develop -c pnpm typecheck >/tmp/optA-type.log 2>&1; echo "typecheck $?"
nix develop .#checks.x86_64-linux.lowland-check-tests-integration -c sh -c 'cd packages/lowland && node --test --test-name-pattern="powers off|answers while|signals end" src/guest/agent.test.ts' 2>&1 | grep -E '^(✔|✖)|actual|expected'
for e in chromium firefox webkit; do echo "== $e"; sh .amp/in/orb-backup/repro/spec.sh $e kill-busy.spec.js > /tmp/optA-$e.log 2>&1; echo "exit $?"; grep -E 'passed|failed|✘|Received|Expected|^ *[-+] ' /tmp/optA-$e.log | head -20; done
echo OPTA DONE
