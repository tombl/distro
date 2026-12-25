// SPDX-License-Identifier: MIT

import test from "node:test";
import { setTimeout } from "node:timers/promises";
import { root_device } from "../../test/assets.ts";
import { guestAgent } from "../guest/index.ts";
import { bootMachine, consoleDevice } from "../machine/index.ts";

test("endless input is read only until the guest's buffers are full", async () => {
  let chunks = 0;
  const line = new TextEncoder().encode("endless\n");
  const input = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        // Lets the timer below run even if nothing ever holds the input.
        if (++chunks % 100 === 0) await setTimeout();
        controller.enqueue(line);
      },
    },
    { highWaterMark: 0 },
  );
  const guest = guestAgent();
  const machine = await bootMachine({
    cpus: 1,
    plugins: [root_device(), guest, consoleDevice(input, null)],
  });
  // Nothing in the guest reads the console, so the count has to settle.
  let before;
  do {
    before = chunks;
    await setTimeout(100);
  } while (chunks !== before);
  machine.close();
  await machine.closed;
});
