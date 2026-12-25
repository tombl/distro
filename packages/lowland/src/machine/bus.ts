// SPDX-License-Identifier: MIT

import type { DeviceTreeNode } from "./devicetree.ts";
import type { Imports } from "./wasm.ts";
import { claim_transport, type VirtioDevice, type VirtioTransport } from "../virtio/index.ts";

const VIRTIO_ID_GPU = 16;
const VIRTIO_ID_INPUT = 18;

/** A machine's virtio devices, in device-tree order. */
export class VirtioBus {
  readonly #devices: VirtioTransport[] = [];
  #taken = false;

  /**
   * Takes ownership of every device it can, so that `close()` releases them
   * all. Call `validate()` before using them.
   */
  constructor(devices: readonly VirtioDevice[]) {
    for (const { virtio } of devices) {
      if (claim_transport(virtio)) this.#devices.push(virtio);
      else this.#taken = true;
    }
  }

  validate() {
    if (this.#taken) throw new TypeError("virtio device already belongs to a machine or worker");
  }

  /** Whether the kernel needs its display and input drivers. */
  get has_display() {
    return this.#devices.some(({ id }) => id === VIRTIO_ID_GPU || id === VIRTIO_ID_INPUT);
  }

  /** The `virtio{i}` device-tree nodes, keyed by node name. */
  describe(): Record<string, DeviceTreeNode> {
    return Object.fromEntries(
      this.#devices.map((device, i) => [
        `virtio${i}`,
        {
          compatible: "virtio,wasm",
          "host-id": i,
          "virtio-device-id": device.id,
          features: device.features,
          config: device.config,
        },
      ]),
    );
  }

  /** Connects every device to the kernel. Returns the `virtio` import table. */
  attach({
    memory,
    trigger_irq,
    on_error,
  }: {
    memory: WebAssembly.Memory;
    trigger_irq: (irq: number) => void;
    on_error: (error: unknown) => void;
  }): Imports["virtio"] {
    const connected = this.#devices.map((device) =>
      device.attach({ memory, trigger_irq, on_error }),
    );
    const at = (dev: number) => connected[dev]!;
    // The guest sleeps until the word at `done` is set, and `irq` wakes it.
    const finish = (done: number, irq: number) => {
      if (!done) return;
      Atomics.store(new Int32Array(memory.buffer, done >>> 0, 1), 0, 1);
      trigger_irq(irq);
    };

    return {
      set_features: (dev, features) => at(dev).set_features(features),
      setup: (dev, config_irq, config_addr, config_len) =>
        at(dev).setup(config_irq, config_addr >>> 0, config_len >>> 0),
      enable_vring: (dev, vq, size, desc_addr, irq) =>
        at(dev).enable_queue(vq, size, desc_addr >>> 0, irq),
      disable_vring: (dev, vq) => at(dev).disable_queue(vq),
      notify: (dev, vq) => at(dev).notify(vq),
      reset: (dev, done, irq) => {
        // The guest reuses the memory it gave this device once this is finished.
        void at(dev)
          .reset()
          .catch(on_error)
          .finally(() => finish(done, irq));
      },
      config_written: (dev, done, irq) => {
        void at(dev)
          .config_written()
          .catch(on_error)
          .finally(() => finish(done, irq));
      },
    };
  }

  /** Closes every device, rejecting with the first failure. */
  async close(): Promise<void> {
    const results = await Promise.allSettled(this.#devices.map((device) => device.close()));
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
  }
}
