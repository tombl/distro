import assert from "node:assert/strict";
import test from "node:test";
import { blockDevice, memoryStorage } from "../../src/devices/index.ts";
import { guestAgent } from "../../src/guest/index.ts";
import { bootMachine } from "../../src/machine/index.ts";
import { virtio_bench } from "./assets.ts";

test("every block benchmark thread does I/O even in a one-millisecond run", async () => {
  const threads = 16;
  const region = 64 * 1024;
  const bytes = new Uint8Array(threads * region);
  const disk = blockDevice(memoryStorage(bytes, { writable: true }), { serial: "bench" });
  const agent = guestAgent();
  await using machine = await bootMachine({ cpus: 2, devices: [disk, agent] });
  const guest = await agent.init(machine);
  await guest.fs.mkdir("/bench");
  await guest.mount("tmpfs", "/bench", { type: "tmpfs" });
  await guest.fs.writeFile("/bench/guest", virtio_bench);
  await guest.fs.chmod("/bench/guest", 0o755);

  const { status, stderr } = await guest.run([
    "/bench/guest",
    "block",
    "/dev/disk/by-id/virtio-bench",
    "write",
    "random",
    "4096",
    String(threads),
    "1",
  ]);
  assert.ok(status.success, new TextDecoder().decode(stderr));
  // Each thread starts at the first block of its own region.
  for (let i = 0; i < threads; i++) {
    assert.equal(bytes[i * region], 0x5a, `thread ${i} missed the measurement window`);
  }
});
