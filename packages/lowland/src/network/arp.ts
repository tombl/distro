// SPDX-License-Identifier: MIT

import { Bytes, Struct, U16BE, U32BE, U8 } from "../bytes/index.ts";
import { EthernetHeader, Mac } from "./ethernet.ts";
import type { MacAddress } from "../internal/ethernet.ts";
import { BROADCAST_MAC, EthernetType, ipv4String, type LinkPeer, onAbort } from "./inet.ts";

class ArpPacket extends Struct({
  hardware_type: U16BE,
  protocol_type: U16BE,
  hardware_length: U8,
  protocol_length: U8,
  operation: U16BE,
  sender_mac: Mac,
  sender_ip: U32BE,
  target_mac: Mac,
  target_ip: U32BE,
}) {}

const ArpOperation = { REQUEST: 1, REPLY: 2 } as const;

/** Linux's default `mcast_solicit`: three requests, one second apart. */
const ARP_ATTEMPTS = 3;
const ARP_RETRY_MS = 1_000;
/** Entries are re-resolved after this long, like Linux's reachable time. */
const ARP_ENTRY_TTL_MS = 30_000;

interface ArpEntry extends LinkPeer {
  readonly expires: number;
  readonly release: () => void;
}

interface ArpPending {
  readonly done: PromiseWithResolvers<LinkPeer>;
  timer: ReturnType<typeof setTimeout>;
  attempts: number;
}

export interface ArpOptions {
  readonly address: number;
  readonly macAddress: MacAddress;
  send(frame: Uint8Array): Promise<void>;
}

/**
 * The ARP half of an IPv4 host: it answers requests for its own address and
 * resolves any on-link address by broadcasting requests. Entries live only
 * while the Ethernet port that answered stays open.
 */
export class Arp {
  private readonly options: ArpOptions;
  private readonly entries = new Map<number, ArpEntry>();
  private readonly pending = new Map<number, ArpPending>();
  private closed = false;

  constructor(options: ArpOptions) {
    this.options = options;
  }

  private frame(
    operation: number,
    target_mac: MacAddress,
    target_ip: number,
    destination: MacAddress,
  ) {
    const frame = new Bytes(EthernetHeader.size + ArpPacket.size);
    frame.alloc(EthernetHeader).value = {
      destination: [...destination],
      source: [...this.options.macAddress],
      type: EthernetType.ARP,
    };
    frame.alloc(ArpPacket).value = {
      hardware_type: 1,
      protocol_type: EthernetType.IPv4,
      hardware_length: Mac.size,
      protocol_length: 4,
      operation,
      sender_mac: [...this.options.macAddress],
      sender_ip: this.options.address,
      target_mac: [...target_mac],
      target_ip,
    };
    return frame.array;
  }

  private sendRequest(address: number) {
    void this.options
      .send(this.frame(ArpOperation.REQUEST, [0, 0, 0, 0, 0, 0], address, BROADCAST_MAC))
      .catch(() => {});
  }

  private learn(address: number, mac: MacAddress, signal: AbortSignal) {
    if (signal.aborted) return;
    this.forget(address);
    const peer: LinkPeer = { mac: [...mac] as unknown as MacAddress, signal };
    const release = onAbort(signal, () => {
      if (this.entries.get(address)?.signal === signal) this.forget(address);
    });
    this.entries.set(address, { ...peer, expires: Date.now() + ARP_ENTRY_TTL_MS, release });
    const pending = this.pending.get(address);
    if (pending) {
      clearTimeout(pending.timer);
      this.pending.delete(address);
      pending.done.resolve(peer);
    }
  }

  private forget(address: number) {
    const entry = this.entries.get(address);
    if (!entry) return;
    entry.release();
    this.entries.delete(address);
  }

  /** Handles one ARP frame from the port that `signal` belongs to. */
  receive(frame: Uint8Array, signal: AbortSignal) {
    if (this.closed || frame.byteLength < EthernetHeader.size + ArpPacket.size) return;
    const packet = new ArpPacket(frame.subarray(EthernetHeader.size));
    if (
      packet.hardware_type !== 1 ||
      packet.protocol_type !== EthernetType.IPv4 ||
      packet.hardware_length !== Mac.size ||
      packet.protocol_length !== 4
    )
      return;
    const sender_mac = packet.sender_mac as unknown as MacAddress;
    const for_us = packet.target_ip === this.options.address;
    // RFC 826: refresh a known sender, and add one that is talking to us.
    // A sender without an address (an RFC 5227 probe) teaches nothing.
    if (packet.sender_ip !== 0 && (for_us || this.entries.has(packet.sender_ip))) {
      this.learn(packet.sender_ip, sender_mac, signal);
    }
    if (for_us && packet.operation === ArpOperation.REQUEST) {
      void this.options
        .send(this.frame(ArpOperation.REPLY, sender_mac, packet.sender_ip, sender_mac))
        .catch(() => {});
    }
  }

  /** Resolves `address` to the peer that owns it on the link. */
  resolve(address: number, signal?: AbortSignal): Promise<LinkPeer> {
    if (this.closed) return Promise.reject(new Error("IPv4 host is closed"));
    if (signal?.aborted) return Promise.reject(signal.reason);
    const entry = this.entries.get(address);
    if (entry && entry.expires > Date.now()) return Promise.resolve(entry);
    let pending = this.pending.get(address);
    if (!pending) {
      const done = Promise.withResolvers<LinkPeer>();
      void done.promise.catch(() => {});
      const started: ArpPending = { done, timer: undefined!, attempts: 1 };
      const retry = () => {
        if (this.pending.get(address) !== started) return;
        if (started.attempts === ARP_ATTEMPTS) {
          this.pending.delete(address);
          done.reject(new Error(`no ARP reply from ${ipv4String(address)}`));
          return;
        }
        started.attempts++;
        this.sendRequest(address);
        started.timer = setTimeout(retry, ARP_RETRY_MS);
      };
      started.timer = setTimeout(retry, ARP_RETRY_MS);
      this.pending.set(address, started);
      this.sendRequest(address);
      pending = started;
    }
    const shared = pending;
    if (!signal) return shared.done.promise;
    return new Promise<LinkPeer>((resolve, reject) => {
      const release = onAbort(signal, () => reject(signal.reason));
      shared.done.promise.then(resolve, reject).finally(release);
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const address of [...this.entries.keys()]) this.forget(address);
    const error = new Error("IPv4 host is closed");
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.done.reject(error);
    }
    this.pending.clear();
  }
}
