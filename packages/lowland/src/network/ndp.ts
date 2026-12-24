// SPDX-License-Identifier: MIT

import { Bytes, Struct, U16BE, U32BE, U8 } from "../bytes/index.ts";
import type { MacAddress } from "../internal/ethernet.ts";
import { Ipv6Address, ipv6String, type IpPacket, type LinkPeer } from "./inet.ts";
import { Neighbours } from "./neighbours.ts";

/** The first four bytes of every ICMPv6 message. */
export class Icmp6Header extends Struct({
  type: U8,
  code: U8,
  header_checksum: U16BE,
}) {}

export const Icmp6Type = {
  ECHO_REQUEST: 128,
  ECHO_REPLY: 129,
  ROUTER_SOLICITATION: 133,
  ROUTER_ADVERTISEMENT: 134,
  NEIGHBOUR_SOLICITATION: 135,
  NEIGHBOUR_ADVERTISEMENT: 136,
} as const;

/** What a neighbour solicitation or advertisement carries after its header. */
class NeighbourMessage extends Struct({
  flags: U32BE,
  target: Ipv6Address,
}) {}

class RouterAdvertisement extends Struct({
  hop_limit: U8,
  flags: U8,
  router_lifetime: U16BE,
  reachable_time: U32BE,
  retransmit_timer: U32BE,
}) {}

class PrefixInformation extends Struct({
  type: U8,
  length: U8,
  prefix_length: U8,
  flags: U8,
  valid_lifetime: U32BE,
  preferred_lifetime: U32BE,
  reserved: U32BE,
  prefix: Ipv6Address,
}) {}

const NdpOption = {
  SOURCE_LINK_ADDRESS: 1,
  TARGET_LINK_ADDRESS: 2,
  PREFIX_INFORMATION: 3,
} as const;
const ROUTER = 0x8000_0000;
const SOLICITED = 0x4000_0000;
const OVERRIDE = 0x2000_0000;
const ON_LINK = 0x80;
const AUTONOMOUS = 0x40;

/** RFC 4861 requires this of every NDP message: no router has forwarded it. */
export const NDP_HOP_LIMIT = 255;
/** RFC 8319's longest lifetime, 18 hours, so a paused machine keeps its route. */
const ROUTER_LIFETIME_SECONDS = 0xffff;

export const ALL_NODES = (0xff02n << 112n) | 1n;
export const ALL_ROUTERS = (0xff02n << 112n) | 2n;

/** The multicast group that everyone with an address like `address` joins. */
export function solicited_node(address: bigint) {
  return (0xff02n << 112n) | 0x1_ff00_0000n | (address & 0xff_ffffn);
}

/** The Ethernet address of a multicast group. */
export function multicast_mac(group: bigint): MacAddress {
  const low = Number(group & 0xffff_ffffn);
  return [0x33, 0x33, low >>> 24, (low >>> 16) & 0xff, (low >>> 8) & 0xff, low & 0xff];
}

/** The interface identifier that Linux gives a card with this address (RFC 4291). */
export function interface_id(mac: MacAddress) {
  const bytes = [mac[0] ^ 2, mac[1], mac[2], 0xff, 0xfe, mac[3], mac[4], mac[5]];
  return bytes.reduce((value, byte) => (value << 8n) | BigInt(byte), 0n);
}

/** Finds a link address among an NDP message's options. */
function link_address(options: Uint8Array, type: number): MacAddress | undefined {
  for (let offset = 0; offset + 8 <= options.byteLength;) {
    const length = options[offset + 1]! * 8;
    if (length === 0) return;
    if (options[offset] === type) {
      return [...options.subarray(offset + 2, offset + 8)] as unknown as MacAddress;
    }
    offset += length;
  }
  return;
}

export interface NdpOptions {
  /** The global address, then the link-local one. */
  readonly addresses: readonly [bigint, bigint];
  readonly macAddress: MacAddress;
  /** Set for a router: the prefix its link's hosts make their addresses in. */
  readonly prefix?: { readonly address: bigint; readonly length: number };
  /** Sends one ICMPv6 message whose checksum is still zero. */
  send(mac: MacAddress, source: bigint, destination: bigint, message: Uint8Array): Promise<void>;
}

/**
 * The neighbour discovery half of an IPv6 host: it answers solicitations for
 * its own addresses, resolves on-link ones, and, on a router, tells hosts the
 * prefix and default route to configure themselves with.
 */
export class Ndp {
  private readonly options: NdpOptions;
  private readonly neighbours: Neighbours<bigint>;

  constructor(options: NdpOptions) {
    this.options = options;
    this.neighbours = new Neighbours({
      solicit: (address) => this.solicit(address),
      unanswered: (address) => new Error(`no neighbour advertisement from ${ipv6String(address)}`),
      closed: () => new Error("IPv6 host is closed"),
    });
  }

  private send(mac: MacAddress, source: bigint, destination: bigint, message: Uint8Array) {
    void this.options.send(mac, source, destination, message).catch(() => {});
  }

  private link_option(message: Bytes, type: number) {
    message.append(Uint8Array.of(type, 1, ...this.options.macAddress));
  }

  private solicit(target: bigint) {
    const message = new Bytes(Icmp6Header.size + NeighbourMessage.size + 8);
    message.alloc(Icmp6Header).value = {
      type: Icmp6Type.NEIGHBOUR_SOLICITATION,
      code: 0,
      header_checksum: 0,
    };
    message.alloc(NeighbourMessage).value = { flags: 0, target };
    this.link_option(message, NdpOption.SOURCE_LINK_ADDRESS);
    const group = solicited_node(target);
    this.send(multicast_mac(group), this.options.addresses[0], group, message.array);
  }

  /** Tells `packet`'s sender that `target` is this host's. */
  private advertise_address(packet: IpPacket<bigint>, target: bigint) {
    const message = new Bytes(Icmp6Header.size + NeighbourMessage.size + 8);
    message.alloc(Icmp6Header).value = {
      type: Icmp6Type.NEIGHBOUR_ADVERTISEMENT,
      code: 0,
      header_checksum: 0,
    };
    // A sender that is still checking its own address has none to answer to.
    const anonymous = packet.source === 0n;
    const flags = (this.options.prefix ? ROUTER : 0) + (anonymous ? 0 : SOLICITED) + OVERRIDE;
    message.alloc(NeighbourMessage).value = { flags, target };
    this.link_option(message, NdpOption.TARGET_LINK_ADDRESS);
    if (anonymous) this.send(multicast_mac(ALL_NODES), target, ALL_NODES, message.array);
    else this.send(packet.mac, target, packet.source, message.array);
  }

  /** On a router, tells every host on the link how to configure itself. */
  advertise() {
    const { prefix, addresses } = this.options;
    if (!prefix) return;
    const message = new Bytes(
      Icmp6Header.size + RouterAdvertisement.size + PrefixInformation.size + 8,
    );
    message.alloc(Icmp6Header).value = {
      type: Icmp6Type.ROUTER_ADVERTISEMENT,
      code: 0,
      header_checksum: 0,
    };
    message.alloc(RouterAdvertisement).value = {
      hop_limit: 64,
      flags: 0,
      router_lifetime: ROUTER_LIFETIME_SECONDS,
      reachable_time: 0,
      retransmit_timer: 0,
    };
    message.alloc(PrefixInformation).value = {
      type: NdpOption.PREFIX_INFORMATION,
      length: PrefixInformation.size / 8,
      prefix_length: prefix.length,
      flags: ON_LINK | AUTONOMOUS,
      valid_lifetime: 0xffff_ffff,
      preferred_lifetime: 0xffff_ffff,
      reserved: 0,
      prefix: prefix.address,
    };
    this.link_option(message, NdpOption.SOURCE_LINK_ADDRESS);
    this.send(multicast_mac(ALL_NODES), addresses[1], ALL_NODES, message.array);
  }

  /** Handles one message, whose checksum and hop limit have been verified. */
  receive(packet: IpPacket<bigint>) {
    const body = packet.payload.subarray(Icmp6Header.size);
    switch (packet.payload[0]) {
      case Icmp6Type.ROUTER_SOLICITATION:
        this.advertise();
        return;
      case Icmp6Type.NEIGHBOUR_SOLICITATION: {
        if (body.byteLength < NeighbourMessage.size) return;
        const { target } = new NeighbourMessage(body);
        if (!this.options.addresses.includes(target)) return;
        const options = body.subarray(NeighbourMessage.size);
        const mac = link_address(options, NdpOption.SOURCE_LINK_ADDRESS);
        if (packet.source !== 0n && mac) this.neighbours.learn(packet.source, mac, packet.signal);
        this.advertise_address(packet, target);
        return;
      }
      case Icmp6Type.NEIGHBOUR_ADVERTISEMENT: {
        if (body.byteLength < NeighbourMessage.size) return;
        const { target } = new NeighbourMessage(body);
        const options = body.subarray(NeighbourMessage.size);
        const mac = link_address(options, NdpOption.TARGET_LINK_ADDRESS) ?? packet.mac;
        this.neighbours.learn(target, mac, packet.signal);
      }
    }
  }

  resolve(address: bigint, signal?: AbortSignal): Promise<LinkPeer> {
    return this.neighbours.resolve(address, signal);
  }

  close() {
    this.neighbours.close();
  }
}
