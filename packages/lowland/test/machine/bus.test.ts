// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { entropyDevice } from "../../src/devices/index.ts";
import { attach_devices } from "./virtio-fixture.ts";

test("a reset with a bad acknowledgement address crashes the machine, not the host", async () => {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
  for (const done of [2, 0x10000]) {
    const failure = Promise.withResolvers<unknown>();
    const imports = attach_devices({
      memory,
      devices: [entropyDevice()],
      trigger_irq() {},
      on_error: failure.resolve,
    });
    imports.reset(0, done, 1);
    assert.ok((await failure.promise) instanceof RangeError);
  }
});
