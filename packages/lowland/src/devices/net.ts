// SPDX-License-Identifier: MIT

import { Struct, U16LE, U8 } from "../bytes/index.ts";
import { finishes_before } from "../internal/abort.ts";
import { assert } from "../internal/assert.ts";
import { checksum } from "../internal/checksum.ts";
import {
  device_mac,
  guest_receivers,
  type EthernetNetwork,
  type EthernetPort,
  type MacAddress,
} from "../internal/ethernet.ts";
import { PackedVirtqueue } from "../virtio/queue.ts";
import { tcp_segments } from "../internal/offload.ts";
import {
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
// The longest frame of a 1500-byte MTU with a VLAN tag, which is what Linux
// takes unless its MTU is raised. Another guest can send longer ones, which are
// lost, as on a real network; held, one could wait for buffers forever.
const MAX_FRAME_BYTES = 1518;
/** How long sending may keep the host from its other work, in ms. */
const TRANSMIT_TURN_MS = 10;

const NetFeatures = {
  /** The guest may leave a TCP or UDP checksum for the device to finish. */
  CSUM: 1n << 0n,
  GUEST_CSUM: 1n << 1n,
  GUEST_TSO4: 1n << 7n,
  /** The guest takes its address from the configuration. */
  MAC: 1n << 5n,
  /** The guest may send TCP/IPv4 frames of up to 64 KiB. */
  HOST_TSO4: 1n << 11n,
  /** The same for TCP/IPv6. */
  HOST_TSO6: 1n << 12n,
  // Without mergeable buffers Linux reserves MAX_SKB_FRAGS pages per slot.
  MRG_RXBUF: 1n << 15n,
} as const;
const NEEDS_CHECKSUM = 1;
const GSO_TCPV4 = 1;
const GSO_TCPV6 = 4;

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

function write_frame(chains: VirtqueueChain[], { frame, segment_size }: PendingFrame) {
  // The switch permits GSO here only from the host, whose data frames have
  // untagged Ethernet and fixed IPv4 and TCP headers without options.
  const header = new Uint8Array(VirtioNetHeader.size);
  VirtioNetHeader.set(new DataView(header.buffer), 0, {
    flags: segment_size ? NEEDS_CHECKSUM : 0,
    gso_type: segment_size ? GSO_TCPV4 : 0,
    header_length: segment_size ? 14 + 20 + 20 : 0,
    gso_size: segment_size ?? 0,
    checksum_start: segment_size ? 14 + 20 : 0,
    checksum_offset: segment_size ? 16 : 0,
    buffer_count: chains.length,
  });
  let offset = 0;
  for (const chain of chains) {
    const before = offset;
    for (const { array, writable } of chain) {
      assert(writable, "virtio-net receive descriptor must be writable");
      const prefix = header.subarray(offset, offset + array.length);
      array.set(prefix);
      offset += prefix.length;
      if (prefix.length === array.length) continue;
      const start = offset - header.length;
      const bytes = frame.subarray(start, start + array.length - prefix.length);
      array.set(bytes, prefix.length);
      offset += bytes.length;
    }
    chain.release(offset - before);
  }
}

interface PendingFrame {
  frame: Uint8Array;
  segment_size?: number;
  delivered?: PromiseWithResolvers<void>;
}

class NetworkDriver implements VirtioDriver {
  readonly id = 1;
  readonly queues = 2;
  readonly features =
    NetFeatures.CSUM |
    NetFeatures.MAC |
    NetFeatures.HOST_TSO4 |
    NetFeatures.HOST_TSO6 |
    NetFeatures.GUEST_CSUM |
    NetFeatures.GUEST_TSO4 |
    NetFeatures.MRG_RXBUF;
  readonly config: Uint8Array;
  readonly #lifetime: AbortSignal;
  readonly #port: EthernetPort;
  readonly #rx: VirtqueueChain[] = [];
  #queue?: PackedVirtqueue;
  readonly #pending: PendingFrame[] = [];

  constructor({ signal }: VirtioContext, network: EthernetNetwork, macAddress: MacAddress) {
    this.config = Uint8Array.from(macAddress);
    this.#lifetime = signal;
    const receive = (frame: Uint8Array, _source: AbortSignal, size?: number) =>
      this.#receive(frame, size);
    guest_receivers.add(receive);
    this.#port = network.addPort(receive);
    signal.addEventListener("abort", () => {
      this.#port.close();
      this.#rx.length = 0;
      for (const { delivered } of this.#pending.splice(0)) delivered?.resolve();
    });
  }

  #receive(frame: Uint8Array, segment_size?: number): void | Promise<void> {
    if (this.#lifetime.aborted || this.#pending.length >= MAX_PENDING_FRAMES) return;
    if (segment_size === undefined && frame.byteLength > MAX_FRAME_BYTES) return;
    const pending: PendingFrame = { frame, segment_size };
    if (!this.#pending.length && this.#deliver(pending)) return;
    pending.frame = frame.slice();
    this.#pending.push(pending);
    if (this.#pending.length <= RECEIVE_BACKLOG) return;
    pending.delivered = Promise.withResolvers();
    return pending.delivered.promise;
  }

  #deliver(pending: PendingFrame) {
    let remaining = VirtioNetHeader.size + pending.frame.length;
    let count = 0;
    while (remaining > 0) {
      const chain = this.#rx[count++];
      if (!chain) return false;
      for (const buffer of chain) remaining -= buffer.array.length;
    }
    const chains = this.#rx.splice(0, count);
    if (count === 1) write_frame(chains, pending);
    else this.#queue!.releaseTogether(() => write_frame(chains, pending));
    return true;
  }

  kick(index: number, queue: Virtqueue, signal: AbortSignal) {
    if (index === 0) {
      if (signal.aborted) return;
      if (this.#queue !== queue) {
        assert(queue instanceof PackedVirtqueue);
        this.#queue = queue;
        signal.addEventListener(
          "abort",
          () => {
            this.#rx.length = 0;
            this.#queue = undefined;
          },
          { once: true },
        );
      }
      for (const chain of queue) this.#rx.push(chain);
      while (this.#pending.length && this.#deliver(this.#pending[0]!)) {
        this.#pending.shift()!.delivered?.resolve();
      }
      return;
    }
    return this.#transmit(queue, signal);
  }

  async #transmit(queue: Virtqueue, signal: AbortSignal) {
    let turn_ends = performance.now() + TRANSMIT_TURN_MS;
    for (const chain of queue) {
      const chunks: Uint8Array[] = [];
      let length = 0;
      for (const descriptor of chain) {
        assert(!descriptor.writable, "virtio-net transmit descriptor must be readable");
        chunks.push(descriptor.array);
        length += descriptor.array.byteLength;
      }
      assert(length >= VirtioNetHeader.size, "short virtio-net transmit header");
      const packet = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        packet.set(chunk, offset);
        offset += chunk.length;
      }
      // Holding the chain until the network accepts the frame throttles the
      // guest, but a recipient that never does must not hold up a reset.
      if (!(await finishes_before(signal, this.#send(packet)))) return;
      chain.release(0);
      // A guest can send as fast as this loop, which awaits only microtasks.
      if (performance.now() < turn_ends) continue;
      await new Promise((resolve) => setTimeout(resolve));
      turn_ends = performance.now() + TRANSMIT_TURN_MS;
    }
  }

  /** Sends one frame, finishing whatever work the guest left to the device. */
  async #send(packet: Uint8Array) {
    const header = new VirtioNetHeader(packet);
    const frame = packet.subarray(VirtioNetHeader.size);
    if (header.gso_type === GSO_TCPV4 || header.gso_type === GSO_TCPV6) {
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
