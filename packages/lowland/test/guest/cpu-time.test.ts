import assert from "node:assert/strict";
import test from "node:test";
import { bootMachine } from "../../src/machine/index.ts";
import { guestAgent } from "../../src/guest/index.ts";
import { cpu_time } from "./assets.ts";
import { mountRoot, rootDevice } from "./system.ts";

test("CPU time is split between user code and the kernel", { timeout: 120_000 }, async (t) => {
  const agent = guestAgent();
  await using machine = await bootMachine({ cpus: 1, devices: [rootDevice(), agent] });
  const guest = await agent.init(machine);
  await mountRoot(guest);
  await guest.fs.writeFile("/tmp/cpu-time", cpu_time);
  await guest.fs.chmod("/tmp/cpu-time", 0o755);
  const { status, stdout, stderr } = await guest.run(["/tmp/cpu-time"]);
  const text = new TextDecoder();
  const output = text.decode(stdout) + text.decode(stderr);
  t.diagnostic(output);
  assert.deepEqual(status, { success: true, code: 0, signal: null }, output);
});
