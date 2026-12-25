#!/bin/bash
# Usage: shm.sh <distro-shm tree>   The guest suite with only the test, then with the fix; then the runner's.
cd "$1"
git stash push -q packages/lowland/agent/agent.c packages/runner/rootfs-init.sh
nix build --no-link -L .#checks.x86_64-linux.lowland-check-tests-integration >/tmp/shm-before.log 2>&1; echo "before: exit $?"
git stash pop -q
nix build --no-link -L .#checks.x86_64-linux.lowland-check-tests-integration >/tmp/shm-after.log 2>&1; echo "after: exit $?"
nix build --no-link -L .#checks.x86_64-linux.runner-check-tests >/tmp/shm-runner.log 2>&1; echo "runner tests: exit $?"
nix build --no-link -L .#checks.x86_64-linux.runner-check-rootfs-mount >/tmp/shm-mount.log 2>&1; echo "runner mount: exit $?"
nix build --no-link -L .#checks.x86_64-linux.formatting >/tmp/shm-fmt.log 2>&1; echo "formatting: exit $?"
