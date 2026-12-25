// SPDX-License-Identifier: MIT

import { assert } from "../assert.ts";
import {
  type BluetoothDeviceLike,
  type BluetoothPeripheral,
  HciController,
} from "../bluetooth/hci.ts";
import { type Device, public_handle } from "../machine/device.ts";
import { VirtioDevice } from "../virtio/device.ts";
import type { Virtqueue } from "../virtio/queue.ts";
import { RxQueue } from "../virtio/rx.ts";

const TX = 0;

/** A Bluetooth adapter whose devices in range are the ones it was given. */
export interface BluetoothAdapter extends Device {
  /** Brings a device from `navigator.bluetooth.requestDevice()` into range. */
  add(device: BluetoothDeviceLike): BluetoothPeripheral;
}

class VirtioBluetooth extends VirtioDevice {
  readonly #rx = new RxQueue();
  #packets: Uint8Array[] = [];
  #delivering = false;
  readonly controller = new HciController((packet) => {
    this.#packets.push(packet);
    void this.#deliver();
  });

  constructor() {
    // The configuration names a primary controller of no particular vendor.
    super({ id: 40, queues: 2, config: new Uint8Array(5) });
  }

  // The driver posts one buffer at a time, so most packets wait for one.
  async #deliver() {
    if (this.#delivering) return;
    this.#delivering = true;
    while (this.#packets.length > 0 && !this.stopped) {
      await this.#rx.ready();
      this.#rx.deliver((chain) => {
        const [buffer] = chain;
        const packet = this.#packets.shift()!;
        assert(buffer?.writable && buffer.array.byteLength >= packet.byteLength);
        buffer.array.set(packet);
        return packet.byteLength;
      });
    }
    this.#delivering = false;
  }

  protected kick(vq: number, queue: Virtqueue) {
    if (vq !== TX) return this.#rx.post(queue);
    for (const chain of queue) {
      const [packet, trailing] = chain;
      assert(packet && !packet.writable && !trailing, "expected one readable buffer");
      chain.release(0);
      this.controller.receive(packet.array);
    }
  }

  protected reset() {
    this.#rx.reset();
    this.#packets.length = 0;
    this.controller.reset();
  }

  protected stop() {
    this.#rx.close();
    this.controller.reset();
  }
}

/** A virtio Bluetooth LE adapter, visible in the guest as `hci0`. */
export function bluetoothAdapter(): BluetoothAdapter {
  const device = new VirtioBluetooth();
  return public_handle(device, {
    add: (peripheral: BluetoothDeviceLike) => device.controller.add(peripheral),
  });
}
