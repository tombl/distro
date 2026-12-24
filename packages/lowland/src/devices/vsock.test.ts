// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { create_guest_client } from "../guest/client.ts";
import { bootMachine } from "../machine/index.ts";
import { agent_device, network_test, root_device } from "../../test/assets.ts";
import { type VsockConnection, vsockDevice } from "./vsock.ts";

test("a connection ends one direction at a time, or with its machine", async () => {
  // The agent's own device, so that the test can listen on it.
  const vsock = vsockDevice();
  const machine = await bootMachine({
    cpus: 1,
    args: ["root=PARTLABEL=LOWLAND_AGENT", "rootfstype=erofs", "ro", "rootwait", "init=/init"],
    plugins: [agent_device(), root_device(), vsock],
  });
  try {
    const guest = create_guest_client(vsock);
    while (
      !(await guest.ping(1000).then(
        () => true,
        () => false,
      ))
    );
    await guest.fs.writeFile("/tmp/network-test", network_test, { mode: 0o755 });

    const accepted = Promise.withResolvers<VsockConnection>();
    const received = Promise.withResolvers<string>();
    const listener = vsock.listen(12005, async (connection) => {
      accepted.resolve(connection);
      const bytes = await connection.readExactly("still sending".length);
      received.resolve(new TextDecoder().decode(bytes));
    });
    const child = await guest.exec(["/tmp/network-test", "half-close-vsock", "12005"]);
    const connection = await accepted.promise;
    // Writes until the guest's shutdown arrives, even with its buffer full.
    await assert.rejects(async () => {
      for (;;) await connection.write(new Uint8Array(4096));
    }, /receive side/);
    await child.stdin.close();
    assert.equal(await received.promise, "still sending");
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
