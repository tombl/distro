// SPDX-License-Identifier: MIT

import { VirtioBus } from "../src/machine/bus.ts";
import { type Device, device_of, public_handle } from "../src/machine/device.ts";
import { VirtioDevice } from "../src/virtio/device.ts";
import type { Virtqueue } from "../src/virtio/queue.ts";

export type TestQueueHandler = (queue: Virtqueue) => void | PromiseLike<void>;

/** A device whose queues and reset are supplied by the test. */
export class TestDevice extends VirtioDevice {
  readonly #queues: readonly TestQueueHandler[];
  readonly #reset: () => unknown;
  readonly handle: Device;

  constructor(queues: readonly TestQueueHandler[], reset: () => unknown = () => {}) {
    super({ id: 1, queues: queues.length });
    this.#queues = queues;
    this.#reset = reset;
    this.handle = public_handle(this, {});
  }

  protected kick(vq: number, queue: Virtqueue) {
    return this.#queues[vq]!(queue);
  }

  protected reset() {
    this.#reset();
  }
}

export function attach_devices({
  devices,
  ...context
}: {
  memory: WebAssembly.Memory;
  devices: readonly Device[];
  trigger_irq: (irq: number) => void;
  on_error: (error: unknown) => void;
}) {
  return new VirtioBus(devices).attach(context);
}

export function close_device(device: Device) {
  return device_of(device).shutdown();
}
