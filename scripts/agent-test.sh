# usage: agent-test.sh <kernel> <runs>   the #91 test in wt/dtests2 on that kernel
cd /home/user/workspace/wt/dtests2 && cp /home/user/workspace/kernels/$1.wasm packages/lowland/vmlinux.wasm && cp -n /home/user/workspace/wt/distro/packages/lowland/agent.img packages/lowland/ ; pnpm --filter=lowland build >/dev/null 2>&1
cd packages/lowland; for i in $(seq $2); do node --test --test-name-pattern='answers while' src/guest/agent.test.ts 2>&1 | grep -aE '^(✔|✖) answers|AssertionError|Error:' | sort -u | sed "s/^/$1 /"; done
