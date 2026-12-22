// SPDX-License-Identifier: MIT

import { Bytes, Struct, U16LE, U8 } from "../../bytes/index.ts";
import {
  deviceMac,
  type EthernetNetwork,
  type EthernetPort,
  type MacAddress,
} from "../../network/ethernet.ts";
import { assert } from "../util.ts";
import { LocalDevice, type VirtioDevice } from "./device.ts";
import type { Virtqueue, VirtqueueChain } from "./queue.ts";
import { RxQueue } from "./rx.ts";

// Frames for the guest beyond this backlog make `receive` wait until they are
// delivered, which throttles a sender that awaits it.
const RECEIVE_BACKLOG = 16;
// Senders that do not wait, such as broadcast floods, are cut off here.
const MAX_PENDING_FRAMES = 256;

// Modern virtio-net always uses virtio_net_hdr_mrg_rxbuf, even when the
// mergeable-buffer feature itself is not offered.
class VirtioNetHeader extends Struct({
  flags: U8,
  gso_type: U8,
  header_length: U16LE,
  gso_size: U16LE,
  checksum_start: U16LE,
  checksum_offset: U16LE,
  buffer_count: U16LE,
}) {}

/** A virtio-net NIC attached to an Ethernet network. */
export interface NetworkDevice extends VirtioDevice {
  /** The NIC's MAC address. */
  readonly macAddress: MacAddress;
}

/** Configuration for a virtio-net NIC. */
export interface NetworkDeviceOptions {
  /** Defaults to a random locally-administered address. */
  macAddress?: MacAddress;
  /**
   * Adds `ip=dhcp`. Linux selects one responding interface across the
   * machine and waits for DHCP before init. Omit this for an unconfigured
   * NIC or when selecting an interface explicitly with kernel arguments.
   */
  dhcp?: boolean;
}

function write_frame(chain: VirtqueueChain, frame: Uint8Array) {
  const packet = new Bytes(VirtioNetHeader.size + frame.byteLength);
  packet.alloc(VirtioNetHeader).value = {
    flags: 0,
    gso_type: 0,
    header_length: 0,
    gso_size: 0,
    checksum_start: 0,
    checksum_offset: 0,
    buffer_count: 1,
  };
  packet.append(frame);
  const bytes = packet.array;
  let offset = 0;
  for (const descriptor of chain) {
    assert(descriptor.writable, "virtio-net receive descriptor must be writable");
    const length = Math.min(bytes.byteLength - offset, descriptor.array.byteLength);
    if (length > 0) descriptor.array.set(bytes.subarray(offset, offset + length));
    offset += length;
  }
  assert(offset === bytes.byteLength, "virtio-net receive buffer is too small");
  return offset;
}

interface PendingFrame {
  frame: Uint8Array;
  delivered?: PromiseWithResolvers<void>;
}

class VirtioNic extends LocalDevice {
  readonly #port: EthernetPort;
  readonly #rx = new RxQueue();
  readonly #pending: PendingFrame[] = [];
  /**
   * Transmits waiting on a recipient, released when the guest's transmit
   * queue goes away so a stalled recipient cannot hold it. The recipient
   * keeps the frame.
   */
  readonly #waiting = new Set<() => void>();

  constructor(network: EthernetNetwork, macAddress: MacAddress) {
    super({ id: 1, queues: 2, features: 1n << 5n, config: Uint8Array.from(macAddress) });
    this.#port = network.addPort((frame) => this.#receive(frame));
  }

  #receive(frame: Uint8Array): void | Promise<void> {
    if (this.stopped || this.#pending.length >= MAX_PENDING_FRAMES) return;
    const pending: PendingFrame = { frame: frame.slice() };
    this.#pending.push(pending);
    this.#flush();
    if (this.#pending.length <= RECEIVE_BACKLOG) return;
    pending.delivered = Promise.withResolvers();
    return pending.delivered.promise;
  }

  #flush() {
    while (
      this.#pending.length > 0 &&
      this.#rx.deliver((chain) => write_frame(chain, this.#pending[0]!.frame))
    ) {
      this.#pending.shift()!.delivered?.resolve();
    }
  }

  protected kick(vq: number, queue: Virtqueue) {
    if (vq === 0) {
      this.#rx.post(queue);
      this.#flush();
      return;
    }
    return this.#transmit(queue);
  }

  async #transmit(queue: Virtqueue) {
    for (const chain of queue) {
      const chunks: Uint8Array[] = [];
      let length = 0;
      for (const descriptor of chain) {
        assert(!descriptor.writable, "virtio-net transmit descriptor must be readable");
        chunks.push(descriptor.array);
        length += descriptor.array.byteLength;
      }
      assert(length >= VirtioNetHeader.size, "short virtio-net transmit header");
      const frame = new Bytes(length - VirtioNetHeader.size);
      let source_offset = VirtioNetHeader.size;
      for (const chunk of chunks) {
        if (source_offset >= chunk.byteLength) {
          source_offset -= chunk.byteLength;
          continue;
        }
        frame.append(chunk.subarray(source_offset));
        source_offset = 0;
      }
      assert(frame.length === frame.capacity, "short virtio-net transmit frame");
      // Holding the chain until the network accepts the frame throttles the guest.
      let abandon!: () => void;
      const abandoned = new Promise<boolean>((resolve) => (abandon = () => resolve(true)));
      this.#waiting.add(abandon);
      try {
        if (await Promise.race([this.#port.send(frame.array).then(() => false), abandoned])) return;
      } finally {
        this.#waiting.delete(abandon);
      }
      chain.release(0);
    }
  }

  protected reset() {
    // Frames already accepted for the guest survive; its buffers do not.
    this.#rx.reset();
    this.#abandon_transmits();
  }

  #abandon_transmits() {
    for (const abandon of this.#waiting) abandon();
    this.#waiting.clear();
  }

  protected stop() {
    this.#abandon_transmits();
    this.#port.close();
    this.#rx.close();
    for (const { delivered } of this.#pending.splice(0)) delivered?.resolve();
  }
}

/**
 * A virtio-net NIC attached to an Ethernet network. NICs on the same
 * network exchange ordinary Ethernet frames without any host TCP/IP
 * involvement. Frames for the guest are held until it posts receive buffers;
 * past a small backlog, the NIC's port handler returns a promise, so unicast
 * senders that await `EthernetPort.send` are throttled to the guest's pace.
 */
export function networkDevice(
  network: EthernetNetwork,
  options: NetworkDeviceOptions = {},
): NetworkDevice {
  const macAddress = deviceMac(options.macAddress);
  const virtio = new VirtioNic(network, macAddress);
  return options.dhcp ? { virtio, macAddress, args: ["ip=dhcp"] } : { virtio, macAddress };
}
