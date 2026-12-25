// SPDX-License-Identifier: MIT

import { VirtioBus } from "../src/machine/bus.ts";
import { type VirtioDevice, virtioDevice, type VirtioDriver } from "../src/virtio/index.ts";

/** A device whose queues and reset are supplied by the test. */
export function test_device(queues: readonly VirtioDriver["kick"][], reset = () => {}) {
  return virtioDevice(() => ({
    id: 1,
    queues: queues.length,
    kick: (index, queue, signal) => queues[index]!(index, queue, signal),
    reset,
  }));
}

export function attach_devices({
  devices,
  ...context
}: {
  memory: WebAssembly.Memory;
  devices: readonly VirtioDevice[];
  trigger_irq: (irq: number) => void;
  on_error: (error: unknown) => void;
}) {
  return new VirtioBus(devices).attach(context);
}
