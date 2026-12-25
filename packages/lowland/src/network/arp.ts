// SPDX-License-Identifier: MIT

import { Bytes, Struct, U16BE, U32BE, U8 } from "../bytes/index.ts";
import { EthernetHeader, Mac } from "./ethernet.ts";
import type { MacAddress } from "../internal/ethernet.ts";
import { BROADCAST_MAC, EthernetType, ipv4String, type LinkPeer } from "./inet.ts";
import { Neighbours } from "./neighbours.ts";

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

export interface ArpOptions {
  readonly address: number;
  readonly macAddress: MacAddress;
  send(frame: Uint8Array): Promise<void>;
}

/**
 * The ARP half of an IPv4 host: it answers requests for its own address and
 * resolves any on-link address by broadcasting requests.
 */
export class Arp {
  private readonly options: ArpOptions;
  private readonly neighbours: Neighbours<number>;
  private closed = false;

  constructor(options: ArpOptions) {
    this.options = options;
    this.neighbours = new Neighbours({
      solicit: (address) => this.sendRequest(address),
      unanswered: (address) => new Error(`no ARP reply from ${ipv4String(address)}`),
      closed: () => new Error("IPv4 host is closed"),
    });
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
    if (packet.sender_ip !== 0 && (for_us || this.neighbours.has(packet.sender_ip))) {
      this.neighbours.learn(packet.sender_ip, sender_mac, signal);
    }
    if (for_us && packet.operation === ArpOperation.REQUEST) {
      void this.options
        .send(this.frame(ArpOperation.REPLY, sender_mac, packet.sender_ip, sender_mac))
        .catch(() => {});
    }
  }

  /** Resolves `address` to the peer that owns it on the link. */
  resolve(address: number, signal?: AbortSignal): Promise<LinkPeer> {
    return this.neighbours.resolve(address, signal);
  }

  close() {
    this.closed = true;
    this.neighbours.close();
  }
}
