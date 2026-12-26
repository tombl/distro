// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { guestAgent } from "../guest/index.ts";
import { read_artifact } from "../../test/artifact.ts";
import { network_test } from "../../test/disks.ts";
import { boot_system } from "../../test/guest.ts";
import type { VsockConnection } from "./vsock.ts";

test("a connection ends one direction at a time, or with its machine", async () => {
  const agent = guestAgent();
  const { vsock } = agent;
  const { machine, guest } = await boot_system([], agent);
  try {
    await guest.fs.writeFile("/tmp/network-test", await read_artifact(network_test), {
      mode: 0o755,
    });

    const accepted = Promise.withResolvers<VsockConnection>();
    const received = Promise.withResolvers<string>();
    const listener = vsock.listen(12005, async (connection) => {
      accepted.resolve(connection);
      // The guest sends it all at once, and each read gets its part.
      const parts = await Promise.all([
        connection.readExactly("still".length),
        connection.readExactly(" sending".length),
        connection.read(),
      ]);
      received.resolve(parts.map((part) => new TextDecoder().decode(part)).join("|"));
    });
    const child = await guest.exec(["/tmp/network-test", "half-close-vsock", "12005"]);
    const connection = await accepted.promise;
    // Writes until the guest's shutdown arrives, even with its buffer full.
    await assert.rejects(async () => {
      for (;;) await connection.write(new Uint8Array(4096));
    }, /receive side/);
    await child.stdin.close();
    assert.equal(await received.promise, "still| sending|");
    assert.deepEqual(await child.status, { success: true, code: 0, signal: null });
    listener.close();
    await listener.finished;

    // Closing the machine ends the connection of a handler that still reads.
    const reading = Promise.withResolvers<void>();
    const blocked = vsock.listen(12006, async (connection) => {
      reading.resolve();
      await connection.readExactly(1);
    });
    await guest.exec(["/tmp/network-test", "half-close-vsock", "12006"]);
    await reading.promise;
    machine.close();
    await blocked.finished;
  } finally {
    machine.close();
    await machine.closed;
  }
});
