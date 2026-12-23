import assert from "node:assert/strict";
import test from "node:test";
import { bootMachine } from "../../src/machine/index.ts";
import { guestAgent } from "../../src/guest/index.ts";
import { clone_released_memory } from "./assets.ts";
import { collect } from "./helpers.ts";
import { mountRoot, rootDevice } from "./system.ts";

// With several CPUs, a task that has finished with the memory it shared can
// still be on its way out of the kernel when this process runs again.
test("clone() works once other tasks have released the memory", { timeout: 120_000 }, async (t) => {
  const agent = guestAgent();
  await using machine = await bootMachine({ cpus: 4, devices: [rootDevice(), agent] });
  const guest = await agent.init(machine);
  await mountRoot(guest);
  await guest.fs.writeFile("/tmp/clone-released-memory", clone_released_memory);
  await guest.fs.chmod("/tmp/clone-released-memory", 0o755);

  for (const release of ["join", "exit", "exec"]) {
    await t.test(`by ${release}`, async () => {
      const child = await guest.spawn(["/tmp/clone-released-memory", release, "1000"]);
      await child.stdin.close();
      const [stdout, stderr] = await Promise.all([collect(child.stdout), collect(child.stderr)]);
      const text = new TextDecoder();
      assert.equal(text.decode(stdout) + text.decode(stderr), "ok\n");
      assert.deepEqual(await child.status, { success: true, code: 0, signal: null });
    });
  }
});
