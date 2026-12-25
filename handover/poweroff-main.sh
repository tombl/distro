# usage: poweroff-main.sh <cpus>: the poweroff test on main's sources and kernel
cd ~/workspace/main-wt
git checkout -q packages/lowland/test/guest.ts
sed -i "s/bootMachine({ cpus: 1, plugins: \[root_device/bootMachine({ cpus: $1, plugins: [root_device/" packages/lowland/test/guest.ts
grep -n 'cpus:' packages/lowland/test/guest.ts
nix develop .#checks.x86_64-linux.lowland-check-tests-integration -c sh -c 'cd packages/lowland && timeout 80 node --test --test-name-pattern="powers off" src/guest/agent.test.ts; echo "exit $?"' 2>&1 | grep -v -i 'warning\|accept-flake'
git checkout -q packages/lowland/test/guest.ts
