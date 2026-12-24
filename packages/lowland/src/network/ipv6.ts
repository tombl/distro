// SPDX-License-Identifier: MIT

import { checksum } from "../internal/checksum.ts";
import {
  device_mac,
  large_receivers,
  type EthernetNetwork,
  type EthernetPort,
  type MacAddress,
} from "../internal/ethernet.ts";
import { dispose } from "../internal/disposal.ts";
import { Bytes, Struct, U16BE, U32BE, U8 } from "../bytes/index.ts";
import { EthernetHeader } from "./ethernet.ts";
import {
  EthernetType,
  IpProtocol,
  Ipv6Address,
  ipv6Number,
  ipv6String,
  macEqual,
  splitCidr,
  type IpLayer,
  type IpPacket,
  type LinkPeer,
} from "./inet.ts";
import {
  ALL_NODES,
  ALL_ROUTERS,
  Icmp6Header,
  Icmp6Type,
  interface_id,
  Ndp,
  NDP_HOP_LIMIT,
  solicited_node,
} from "./ndp.ts";
import { Reassembler } from "./reassembly.ts";
import { TcpLayer } from "./tcp.ts";
import type {
  IPv6Host,
  TcpConnectOptions,
  TcpConnection,
  UdpConnectOptions,
  UdpConnection,
} from "./types.ts";
import { UdpLayer } from "./udp.ts";

class Ipv6Header extends Struct({
  version_class_and_flow: U32BE,
  payload_length: U16BE,
  next_header: U8,
  hop_limit: U8,
  source: Ipv6Address,
  destination: Ipv6Address,
}) {}

class FragmentHeader extends Struct({
  next_header: U8,
  reserved: U8,
  offset_and_more: U16BE,
  identification: U32BE,
}) {}

class PseudoHeader extends Struct({
  source: Ipv6Address,
  destination: Ipv6Address,
  length: U32BE,
  next_header: U32BE,
}) {}

/** Headers that may stand before the transport's. */
const ExtensionHeader = { HOP_BY_HOP: 0, FRAGMENT: 44, DESTINATION: 60 } as const;

const ETHERNET_MTU = 1500;
const HOP_LIMIT = 64;
const MAX_PAYLOAD = 0xffff;
const FRAGMENT_PAYLOAD =
  Math.floor((ETHERNET_MTU - Ipv6Header.size - FragmentHeader.size) / 8) * 8;

const LINK_LOCAL_PREFIX = 0xfe80n << 112n;
const is_link_local = (address: bigint) => address >> 118n === 0xfe80n >> 6n;
const is_multicast = (address: bigint) => address >> 120n === 0xffn;

export interface IPv6HostOptions {
  /** The host's Ethernet address. Defaults to a random local unicast one. */
  macAddress?: MacAddress;
  /**
   * Announces this host as the link's router. Guests then give themselves an
   * address in its prefix, which has to be a /64, and send it their traffic
   * for other networks.
   */
  router?: boolean;
}

/**
 * Puts an IPv6 host on an Ethernet network at `cidr`, e.g. `fd00::1/64`. Like
 * `ipv4Host`, it speaks TCP and UDP to on-link peers, answers pings, and can
 * take over traffic that peers route through it. With `router`, guests on the
 * network need no other configuration.
 */
export function ipv6Host(
  lan: EthernetNetwork,
  cidr: string,
  options: IPv6HostOptions = {},
): IPv6Host {
  const { address: hostname, prefixLength } = splitCidr(cidr, "IPv6", 128);
  const address = ipv6Number(hostname);
  const host_bits = BigInt(128 - prefixLength);
  const network = (address >> host_bits) << host_bits;
  if (address === 0n || is_multicast(address)) {
    throw new TypeError(`invalid IPv6 host address: ${cidr}`);
  }
  if (options.router && prefixLength !== 64) {
    throw new TypeError(`${cidr} is not a /64, which guests need to pick their own addresses`);
  }
  const macAddress = device_mac(options.macAddress);
  const link_local = LINK_LOCAL_PREFIX | interface_id(macAddress);
  const groups = new Set([ALL_NODES, solicited_node(address), solicited_node(link_local)]);
  if (options.router) groups.add(ALL_ROUTERS);
  const reassembler = new Reassembler();
  let identification = 0;
  let closed = false;

  function ip_frame(
    mac: MacAddress,
    source: bigint,
    destination: bigint,
    next_header: number,
    payload: Uint8Array,
    hop_limit: number,
  ) {
    const frame = new Bytes(EthernetHeader.size + Ipv6Header.size + payload.byteLength);
    frame.alloc(EthernetHeader).value = {
      destination: [...mac],
      source: [...macAddress],
      type: EthernetType.IPv6,
    };
    frame.alloc(Ipv6Header).value = {
      version_class_and_flow: 6 << 28,
      payload_length: payload.byteLength,
      next_header,
      hop_limit,
      source,
      destination,
    };
    frame.append(payload);
    return frame.array;
  }

  async function send(
    mac: MacAddress,
    source: bigint,
    destination: bigint,
    protocol: number,
    payload: Uint8Array,
  ) {
    if (closed) throw new Error("IPv6 host is closed");
    if (payload.byteLength > MAX_PAYLOAD) throw new RangeError("IPv6 payload is too large");
    if (payload.byteLength <= ETHERNET_MTU - Ipv6Header.size) {
      await port.send(ip_frame(mac, source, destination, protocol, payload, HOP_LIMIT));
      return;
    }
    const id = identification++ >>> 0;
    for (let offset = 0; offset < payload.byteLength; offset += FRAGMENT_PAYLOAD) {
      const end = Math.min(offset + FRAGMENT_PAYLOAD, payload.byteLength);
      const fragment = new Bytes(FragmentHeader.size + end - offset);
      fragment.alloc(FragmentHeader).value = {
        next_header: protocol,
        reserved: 0,
        offset_and_more: offset | (end < payload.byteLength ? 1 : 0),
        identification: id,
      };
      fragment.append(payload.subarray(offset, end));
      await port.send(
        ip_frame(
          mac,
          source,
          destination,
          ExtensionHeader.FRAGMENT,
          fragment.array,
          HOP_LIMIT,
        ),
      );
    }
  }

  function pseudo_header(source: bigint, destination: bigint, next_header: number, length: number) {
    const pseudo = new Bytes(PseudoHeader.size);
    pseudo.alloc(PseudoHeader).value = { source, destination, length, next_header };
    return pseudo.array;
  }

  /** Fills in an ICMPv6 message's checksum, which unlike ICMP's covers the addresses. */
  function icmp_checksum(source: bigint, destination: bigint, message: Uint8Array) {
    const header = new Icmp6Header(message);
    header.header_checksum = 0;
    header.header_checksum = checksum(
      pseudo_header(source, destination, IpProtocol.ICMPV6, message.byteLength),
      message,
    );
  }

  const ndp = new Ndp({
    addresses: [address, link_local],
    macAddress,
    prefix: options.router ? { address: network, length: prefixLength } : undefined,
    async send(mac, source, destination, message) {
      if (closed) return;
      icmp_checksum(source, destination, message);
      await port.send(
        ip_frame(mac, source, destination, IpProtocol.ICMPV6, message, NDP_HOP_LIMIT),
      );
    },
  });

  const ip: IpLayer<bigint> = {
    name: "IPv6",
    address,
    mss: ETHERNET_MTU - Ipv6Header.size - 20,
    defaultMss: 1220,
    // NICs offer Linux large receives over IPv4 only.
    canOffload: () => false,
    parse: ipv6Number,
    format: ipv6String,
    pseudoHeader: pseudo_header,
    send,
    isBroadcast: () => false,
    resolve(destination: bigint, signal?: AbortSignal): Promise<LinkPeer> {
      if (closed) return Promise.reject(new Error("IPv6 host is closed"));
      if (destination === address) {
        return Promise.reject(new Error(`${ipv6String(destination)} is this host`));
      }
      if (destination >> host_bits !== network >> host_bits) {
        return Promise.reject(new Error(`${ipv6String(destination)} is not on ${cidr}`));
      }
      return ndp.resolve(destination, signal);
    },
  };
  const tcp = new TcpLayer(ip);
  const udp = new UdpLayer(ip);

  function receive_icmp(packet: IpPacket<bigint>, hop_limit: number) {
    const { payload, source, destination } = packet;
    if (payload.byteLength < 8) return;
    const pseudo = pseudo_header(source, destination, IpProtocol.ICMPV6, payload.byteLength);
    // Over a message that includes its own checksum, a valid sum is zero.
    if (checksum(pseudo, payload) !== 0) return;
    if (payload[0] !== Icmp6Type.ECHO_REQUEST) {
      if (hop_limit === NDP_HOP_LIMIT && payload[1] === 0) ndp.receive(packet);
      return;
    }
    if (!packet.local || payload[1] !== 0) return;
    // A reply is the request with another type.
    const message = payload.slice();
    message[0] = Icmp6Type.ECHO_REPLY;
    icmp_checksum(destination, source, message);
    void send(packet.mac, destination, source, IpProtocol.ICMPV6, message).catch(() => {});
  }

  function receive(frame: Uint8Array, signal: AbortSignal) {
    if (closed || signal.aborted || frame.byteLength < EthernetHeader.size + Ipv6Header.size) return;
    const ethernet = new EthernetHeader(frame);
    if (ethernet.type !== EthernetType.IPv6) return;
    const source_mac = [...ethernet.source] as unknown as MacAddress;
    if (macEqual(source_mac, macAddress) || source_mac[0]! & 1) return;
    const header = new Ipv6Header(frame.subarray(EthernetHeader.size));
    if (header.version_class_and_flow >>> 28 !== 6) return;
    const { source, destination, hop_limit } = header;
    const multicast = is_multicast(destination);
    // A switch floods multicast frames and those for unknown MACs.
    if (multicast ? !groups.has(destination) : !macEqual(ethernet.destination, macAddress)) return;
    if (is_multicast(source)) return;
    const local = destination === address || destination === link_local;
    // RFC 4291: link-local traffic never crosses a router.
    if (!local && !multicast && (is_link_local(source) || is_link_local(destination))) return;

    const start = EthernetHeader.size + Ipv6Header.size;
    if (header.payload_length > frame.byteLength - start) return;
    let payload = frame.subarray(start, start + header.payload_length);
    let next = header.next_header;
    for (;;) {
      if (next === ExtensionHeader.HOP_BY_HOP || next === ExtensionHeader.DESTINATION) {
        const length = (payload[1]! + 1) * 8;
        if (payload.byteLength < 8 || length > payload.byteLength) return;
        next = payload[0]!;
        payload = payload.subarray(length);
      } else if (next === ExtensionHeader.FRAGMENT) {
        if (payload.byteLength <= FragmentHeader.size) return;
        const fragment = new FragmentHeader(payload);
        const more = (fragment.offset_and_more & 1) !== 0;
        const data = payload.subarray(FragmentHeader.size);
        if (more && data.byteLength % 8 !== 0) return;
        const whole = reassembler.add(
          {
            key: `${source}:${destination}:${fragment.identification}`,
            offset: fragment.offset_and_more & ~7,
            more,
            payload: data,
            limit: MAX_PAYLOAD,
          },
          signal,
        );
        if (!whole) return;
        next = fragment.next_header;
        payload = whole;
      } else break;
    }

    const packet: IpPacket<bigint> = {
      source,
      destination,
      payload,
      mac: source_mac,
      signal,
      local,
      broadcast: multicast,
    };
    if (next === IpProtocol.TCP) tcp.receive(packet);
    else if (next === IpProtocol.UDP) udp.receive(packet);
    else if (next === IpProtocol.ICMPV6) receive_icmp(packet, hop_limit);
  }

  // As in ipv4Host: a turn of its own keeps a reply from re-entering its sender.
  const deliver = (frame: Uint8Array, signal: AbortSignal) =>
    Promise.resolve().then(() => receive(frame, signal));
  large_receivers.add(deliver);
  const port: EthernetPort = lan.addPort(deliver);
  // Guests that are already up have stopped asking for a router.
  ndp.advertise();

  function connect(destination: string, options: TcpConnectOptions): Promise<TcpConnection>;
  function connect(destination: string, options: UdpConnectOptions): Promise<UdpConnection>;
  async function connect(
    destination: string,
    options: TcpConnectOptions | UdpConnectOptions,
  ): Promise<TcpConnection | UdpConnection> {
    const target = ipv6Number(destination);
    if (options.transport === "udp") return udp.connect(target, options.port, options.signal);
    return tcp.connect(target, options.port, options.signal);
  }

  function close() {
    if (closed) return;
    tcp.close();
    udp.close();
    closed = true;
    ndp.close();
    reassembler.close();
    port.close();
  }

  return {
    address: ipv6String(address),
    prefixLength,
    macAddress,
    addressOf: ({ macAddress }) => ipv6String(network | interface_id(macAddress)),
    connect,
    listenTcp: (local_port, handler) => tcp.listen(local_port, handler),
    bindUdp: (local_port, handler) => udp.bind(local_port, handler),
    forwardTcp: (handler) => tcp.forward(handler),
    forwardUdp: (handler) => udp.forward(handler),
    close,
    [dispose]: close,
  };
}
