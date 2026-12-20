import assert from "node:assert/strict";
import { guest_test } from "./fixture.ts";
import { collect } from "./helpers.ts";

// Each level starts the next, as a runaway recursion would, up to a depth
// whose processes reserve far more than the limit allows.
const nest = `
n=$1
[ "$n" -ge 100 ] && exit 0
sh /tmp/nest.sh $((n + 1)) || { echo "stopped at $n" >&2; exit 1; }
`;

guest_test("memory limit", async (t, fixture) => {
  // Room for the guest's own processes and a few more at their default
  // 256 MiB maximum.
  const guest = await fixture.spawn([], { memoryLimit: 2 * 1024 ** 3 });
  await guest.fs.writeTextFile("/tmp/nest.sh", nest);

  await t.test("fails processes past the limit with ENOMEM", async () => {
    const nested = await guest.exec(["sh", "/tmp/nest.sh", "0"]);
    await nested.stdin.close();
    const [stderr, status] = await Promise.all([collect(nested.stderr), nested.status]);
    const message = new TextDecoder().decode(stderr);
    assert.equal(status.success, false, "the recursion ran to its end");
    assert.match(message, /out of memory/i);
    assert.match(message, /stopped at \d+/);
  });

  await t.test("releases a process's memory when it ends", async () => {
    for (let i = 0; i < 3; i++) {
      const nested = await guest.exec(["sh", "-c", "sh -c 'sh -c true'"]);
      await nested.stdin.close();
      assert.deepEqual(await nested.status, { success: true, code: 0, signal: null });
    }
  });
});
