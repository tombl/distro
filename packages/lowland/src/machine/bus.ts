// SPDX-License-Identifier: MIT

import type { DeviceTreeNode } from "./devicetree.ts";
import { memory_buffer } from "../memory.ts";
import type { Imports } from "./kernel_interface.ts";
import { claim_transport, type Device, type VirtioTransport } from "../virtio/index.ts";

/** A machine's virtio devices, in device-tree order. */
export class VirtioBus {
  readonly #devices: VirtioTransport[] = [];
  #taken = false;

  /**
   * Takes ownership of every device it can, so that `close()` releases them
   * all. Call `validate()` before using them.
   */
  constructor(devices: readonly Device[]) {
    for (const device of devices) {
      // An invalid entry fails the boot later, once the others are owned.
      const virtio = device?.virtio;
      if (!virtio) continue;
      if (claim_transport(virtio)) this.#devices.push(virtio);
      else this.#taken = true;
    }
  }

  validate() {
    if (this.#taken) throw new TypeError("virtio device already belongs to a machine or worker");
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

    return {
      set_features: (dev, features) => at(dev).set_features(features),
      setup: (dev, config_irq, config_addr, config_len) =>
        at(dev).setup(config_irq, config_addr >>> 0, config_len >>> 0),
      enable_vring: (dev, vq, size, desc_addr, irq) =>
        at(dev).enable_queue(vq, size, desc_addr >>> 0, irq),
      disable_vring: (dev, vq) => at(dev).disable_queue(vq),
      notify: (dev, vq) => at(dev).notify(vq),
      reset: (dev, done) => {
        // The guest sleeps until `done` is set before it reuses the memory
        // it gave this device.
        void at(dev)
          .reset()
          .catch(on_error)
          .finally(() => {
            if (!done) return;
            const address = done >>> 0;
            const word = new Int32Array(memory_buffer(memory, address + 4), address, 1);
            Atomics.store(word, 0, 1);
            Atomics.notify(word, 0);
          });
      },
    };
  }

  /** Closes every device, rejecting with the first failure without waiting for the others. */
  async close(): Promise<void> {
    await Promise.all(this.#devices.map((device) => device.close()));
  }
}
