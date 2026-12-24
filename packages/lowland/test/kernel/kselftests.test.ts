// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { type CommandStatus, type Guest, guestAgent } from "../../src/guest/index.ts";
import { exec, fetch, tree } from "../../src/build/index.ts";
import { bootMachine } from "../../src/machine/index.ts";
import { lib } from "../../src/pkgs/index.ts";
import { Console, pack } from "./probe.ts";

// Left out, by suite:
//
// futex: futex_wait and futex_waitv use System V shared memory, and futex_wait
// also a shared file mapping. futex_wait_uninitialized_heap and
// futex_wait_private_mapped_file map memory. futex_requeue expects a thread to
// block within 10 ms of its creation, which can take longer here.
// futex_requeue_pi and futex_requeue_pi_signal_restart need a signal to
// interrupt a thread that waits in a futex system call.
//
// mqueue: mq_perf_tests is a benchmark, and needs popt.
//
// openat2: rename_attack_test forks. resolve_test mounts a tmpfs in a mount
// namespace.
//
// pidfd: pidfd_poll_test and pidfd_getfd_test fork. pidfd_wait calls clone3(),
// which doesn't take a stack here. pidfd_fdinfo_test and pidfd_setns_test need
// several kinds of namespace. pidfd_test itself lacks the cases that recycle
// a PID in a namespace or share a mapping.
//
// The last two groups were left out before the kernel had namespaces.

/** The kernel's own tests, from the revision bootstrap/by-name/linux builds. */
const REVISION = "876fee99f6bfabcdfe870336c794385b2ef5d627";
const SOURCES = {
  "clone3/clone3_selftests.h": "sha256-vMVIk6g57eIjuirTfpn8Wfhbqu0iFY0xeEZmaseflH8=",
  "futex/functional/futex_requeue_pi_mismatched_ops.c":
    "sha256-qSFY1uEihRabkVysXOgInqG+V88MiExYxSg1NRCa5rk=",
  "futex/functional/futex_wait_timeout.c": "sha256-bPdpsI88FKhJM2ErrjPNhtwi0+8lX0I74YOloQRta/M=",
  "futex/functional/futex_wait_wouldblock.c": "sha256-GlD+R90EhgZcRQeTDA/9KC12wt14mSw24XSTvEo3Ecw=",
  "futex/include/futex2test.h": "sha256-wu905X6v5UO8An+c7TcPk+UJ8hxu26tLxFQmvHA5nBI=",
  "futex/include/futextest.h": "sha256-wB+X3pyOnfM4IMsYp2nSweswqdYRsTbaJxNNrZxw8fQ=",
  "kcmp/kcmp_test.c": "sha256-THvKMZDR/IebJ3+s6g9mkT2OiSA0rdcCgR20wgv7NVo=",
  "kselftest.h": "sha256-Pq001cg+DaRgUXaBSw2YsF9sEfhuwwg/tEqL+SXQxKI=",
  "kselftest_harness.h": "sha256-d0sow4bqGUZeXzL9L4JPsFOhDQOKKyrNBYJzp7fo/Lw=",
  "mqueue/mq_open_tests.c": "sha256-73X72JBD+SNWxhz7SIvH+LxlmLSNRFlN54shABDyJYc=",
  "filesystems/openat2/helpers.h": "sha256-/MkZ4Dxj58vH9Fz2eKYhg5oUtLdVMwkcgq56sHAbRRg=",
  "filesystems/openat2/openat2_test.c": "sha256-9ymj9878KR0lw+PwemXEN9bXia1JAUuuqi/1hl4AwwY=",
  "pidfd/pidfd.h": "sha256-LFKObZdOMPj8kJWnZlygHNib6tb5A6RKBxLMhtmC0Vk=",
  "pidfd/pidfd_open_test.c": "sha256-3PEfCwlzj+NKViofFiK5Ob8mcmPdsxKa26CDGuYmZCQ=",
  "pidfd/pidfd_test.c": "sha256-cBHeuDbFgxgYB2ZVmYe3KUjRnlXotQj8q9oyM9y7fQs=",
};

const selftests = exec({
  label: "kselftests",
  root: tree({
    "/": lib.seed,
    "/src": tree(
      Object.fromEntries(
        Object.entries(SOURCES).map(([path, integrity]) => [
          `/${path}`,
          fetch(
            `https://raw.githubusercontent.com/tombl/linux/${REVISION}/tools/testing/selftests/${path}`,
            integrity,
          ),
        ]),
      ),
    ),
  }),
  env: lib.BUILD_ENV,
  cwd: "/src",
  // The harness forks for every case unless told not to.
  argv: [
    "sh",
    "-ec",
    `mkdir /out
compile() { cc -O2 -D_GNU_SOURCE= -I. "$@"; }
for name in requeue_pi_mismatched_ops wait_timeout wait_wouldblock; do
  compile -DKSELFTEST_HARNESS_NO_FORK= -Ifutex/include -o /out/futex_$name futex/functional/futex_$name.c
done
compile -o /out/kcmp_test kcmp/kcmp_test.c
compile -o /out/mq_open_tests mqueue/mq_open_tests.c
# A fixture runs its cases in a fork. This one has no data, so check for openat2() in each case.
sed -E '
  /^FIXTURE\\(openat2\\)/,/^FIXTURE_TEARDOWN\\(openat2\\)/d
  /^TEST_F\\(openat2, / {
    s/TEST_F\\(openat2, /TEST(/
    n
    a\\
	if (!openat2_supported) SKIP(return, "no openat2()");
  }
' filesystems/openat2/openat2_test.c >filesystems/openat2/cases.c
compile -DKSELFTEST_HARNESS_NO_FORK= -o /out/openat2_test filesystems/openat2/cases.c
compile -o /out/pidfd_open_test pidfd/pidfd_open_test.c
compile -o /out/pidfd_test pidfd/pidfd_test.c
# pidfd_test runs /bin/sleep.
echo 'int main(int argc, char **argv) { return sleep(atoi(argv[1])); }' |
  cc -include stdlib.h -include unistd.h -x c -o /out/sleep -`,
  ],
});

let packed: Promise<Uint8Array> | undefined;

/** Boots a guest with the selftests in /bin, and /tmp to work in. */
async function boot(t: TestContext) {
  const initramfs = await (packed ??= pack(tree({ "/bin": selftests, "/tmp": tree({}) })));
  const agent = guestAgent();
  const machine = await bootMachine({
    // With two, pidfd_test sometimes fails: a clone() without CLONE_VM right after
    // pthread_join() can still find the joined thread in its memory (EOPNOTSUPP).
    cpus: 1,
    initramfs: [initramfs],
    devices: [agent, new Console().device],
    signal: AbortSignal.any([t.signal, AbortSignal.timeout(120_000)]),
  });
  t.after(() => machine[Symbol.asyncDispose]());
  return agent.init(machine);
}

/** Runs a selftest, which must exit with status 0, and returns what it printed. */
async function run(guest: Guest, ...argv: string[]): Promise<string> {
  const child = await guest.spawn(argv, { cwd: "/tmp", stdio: ["null", "pipe", "stdout"] });
  const output = await new Response(child.stdout).text();
  assert.deepEqual(
    await child.status,
    { success: true, code: 0, signal: null } satisfies CommandStatus,
    output,
  );
  return output;
}

test("futex selftests", async (t) => {
  const guest = await boot(t);
  for (const [name, cases] of [
    ["futex_wait_wouldblock", 2],
    ["futex_wait_timeout", 4],
    ["futex_requeue_pi_mismatched_ops", 1],
  ] as const) {
    const output = await run(guest, name);
    assert.doesNotMatch(output, /^not ok|# SKIP|FAIL| failed/m);
    // Cases also print their own "ok" lines, so only the harness's count is reliable.
    assert.match(output, new RegExp(`^# PASSED: ${cases} / ${cases} tests passed\\.$`, "m"));
  }
});

test("kcmp selftest", async (t) => {
  await run(await boot(t), "kcmp_test");
});

test("message queue selftest", async (t) => {
  const output = await run(await boot(t), "mq_open_tests", "/test-queue");
  assert.match(output, /PASS/);
  assert.doesNotMatch(output, /FAIL/);
});

test("openat2 selftest", async (t) => {
  const output = await run(await boot(t), "openat2_test");
  assert.match(output, /^# PASSED: 4 \/ 4 tests passed\.$/m);
  assert.doesNotMatch(output, /# SKIP/);
});

test("pidfd selftests", async (t) => {
  const guest = await boot(t);
  await run(guest, "pidfd_open_test");
  const output = await run(guest, "pidfd_test");
  assert.match(output, /^1\.\.5$/m);
  assert.doesNotMatch(output, /^not ok|# SKIP/m);
  assert.equal(output.match(/^ok \d/gm)?.length, 5);
});
