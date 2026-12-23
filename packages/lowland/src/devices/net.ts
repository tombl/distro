// SPDX-License-Identifier: MIT

import { Bytes, Struct, U16LE, U8 } from "../bytes/index.ts";
import { finishes_before } from "../internal/abort.ts";
import { assert } from "../internal/assert.ts";
import { checksum } from "../internal/checksum.ts";
import {
  device_mac,
  type EthernetNetwork,
  type EthernetPort,
  type MacAddress,
} from "../internal/ethernet.ts";
import { tcp_segments } from "../internal/offload.ts";
import {
  RxQueue,
  virtioDevice,
  type VirtioContext,
  type VirtioDevice,
  type VirtioDriver,
  type Virtqueue,
  type VirtqueueChain,
} from "../virtio/index.ts";

// Frames for the guest beyond this backlog make `receive` wait until they are
// delivered, which throttles a sender that awaits it.
const RECEIVE_BACKLOG = 16;
// Senders that do not wait, such as broadcast floods, are cut off here.
const MAX_PENDING_FRAMES = 256;

const NetFeatures = {
  /** The guest may leave a TCP or UDP checksum for the device to finish. */
  CSUM: 1n << 0n,
  /** The guest takes its address from the configuration. */
  MAC: 1n << 5n,
  /** The guest may send TCP/IPv4 frames of up to 64 KiB. */
  HOST_TSO4: 1n << 11n,
} as const;
const NEEDS_CHECKSUM = 1;
const GSO_TCPV4 = 1;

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

class NetworkDriver implements VirtioDriver {
  readonly id = 1;
  readonly queues = 2;
  readonly features = NetFeatures.CSUM | NetFeatures.MAC | NetFeatures.HOST_TSO4;
  readonly config: Uint8Array;
  readonly #lifetime: AbortSignal;
  readonly #port: EthernetPort;
  readonly #rx = new RxQueue();
  readonly #pending: PendingFrame[] = [];

  constructor({ signal }: VirtioContext, network: EthernetNetwork, macAddress: MacAddress) {
    this.config = Uint8Array.from(macAddress);
    this.#lifetime = signal;
    this.#port = network.addPort((frame) => this.#receive(frame));
    signal.addEventListener("abort", () => {
      this.#port.close();
      this.#rx.close();
      for (const { delivered } of this.#pending.splice(0)) delivered?.resolve();
    });
  }

  #receive(frame: Uint8Array): void | Promise<void> {
    if (this.#lifetime.aborted || this.#pending.length >= MAX_PENDING_FRAMES) return;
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

  kick(index: number, queue: Virtqueue, signal: AbortSignal) {
    if (index === 0) {
      this.#rx.post(queue, signal);
      this.#flush();
      return;
    }
    return this.#transmit(queue, signal);
  }

  async #transmit(queue: Virtqueue, signal: AbortSignal) {
    for (const chain of queue) {
      const chunks: Uint8Array[] = [];
      let length = 0;
      for (const descriptor of chain) {
        assert(!descriptor.writable, "virtio-net transmit descriptor must be readable");
        chunks.push(descriptor.array);
        length += descriptor.array.byteLength;
      }
      assert(length >= VirtioNetHeader.size, "short virtio-net transmit header");
      const packet = new Bytes(length);
      for (const chunk of chunks) packet.append(chunk);
      // Holding the chain until the network accepts the frame throttles the
      // guest, but a recipient that never does must not hold up a reset.
      if (!(await finishes_before(signal, this.#send(packet.array)))) return;
      chain.release(0);
    }
  }

  /** Sends one frame, finishing whatever work the guest left to the device. */
  async #send(packet: Uint8Array) {
    const header = new VirtioNetHeader(packet);
    const frame = packet.subarray(VirtioNetHeader.size);
    if (header.gso_type === GSO_TCPV4) {
      const size = header.gso_size;
      assert(size > 0, "virtio-net segmentation needs a segment size");
      if (this.#port.sendLarge) return this.#port.sendLarge(frame, size);
      for (const segment of tcp_segments(frame, size)) await this.#port.send(segment);
      return;
    }
    if (header.flags & NEEDS_CHECKSUM) {
      const start = header.checksum_start;
      // The field already holds the pseudo-header's sum. A UDP checksum of
      // zero means there is none, and all ones is its equal in either protocol.
      const sum = checksum(frame.subarray(start)) || 0xffff;
      new DataView(frame.buffer, frame.byteOffset).setUint16(start + header.checksum_offset, sum);
    }
    return this.#port.send(frame);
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
  const macAddress = device_mac(options.macAddress);
  const device = virtioDevice((context) => new NetworkDriver(context, network, macAddress));
  return { ...device, macAddress, ...(options.dhcp && { args: ["ip=dhcp"] }) };
}
