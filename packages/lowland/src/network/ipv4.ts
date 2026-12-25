// SPDX-License-Identifier: MIT

import { checksum } from "../internal/checksum.ts";
import {
  device_mac,
  large_peers,
  large_receivers,
  type EthernetNetwork,
  type EthernetPort,
  type MacAddress,
} from "../internal/ethernet.ts";
import { Struct, U16BE, U32BE, U8 } from "../bytes/index.ts";
import { Arp } from "./arp.ts";
import { EthernetHeader } from "./ethernet.ts";
import { answer_echo } from "./icmp.ts";
import {
  BROADCAST_IP,
  BROADCAST_MAC,
  EthernetType,
  IpProtocol,
  ipv4Number,
  ipv4String,
  macEqual,
  parseCidr,
  type IpLayer,
  type IpPacket,
  type LinkPeer,
} from "./inet.ts";
import { Reassembler } from "./reassembly.ts";
import { TcpLayer } from "./tcp.ts";
import type {
  IPv4Host,
  TcpConnectOptions,
  TcpConnection,
  UdpConnectOptions,
  UdpConnection,
} from "./types.ts";
import { UdpLayer } from "./udp.ts";
import { dispose } from "../internal/disposal.ts";

class Ipv4Header extends Struct({
  version_and_header_length: U8,
  type_of_service: U8,
  total_length: U16BE,
  identification: U16BE,
  flags_and_fragment_offset: U16BE,
  time_to_live: U8,
  protocol: U8,
  header_checksum: U16BE,
  source: U32BE,
  destination: U32BE,
}) {}

class PseudoHeader extends Struct({
  source: U32BE,
  destination: U32BE,
  zero: U8,
  protocol: U8,
  length: U16BE,
}) {}

const ETHERNET_MTU = 1500;
const MAX_IP_PAYLOAD = 0xffff - Ipv4Header.size;
const IP_FRAGMENT_PAYLOAD = Math.floor((ETHERNET_MTU - Ipv4Header.size) / 8) * 8;

interface ParsedIpFragment {
  source: number;
  destination: number;
  protocol: number;
  payload: Uint8Array;
  identification: number;
  header_length: number;
  offset: number;
  more_fragments: boolean;
}

function parse_ip(frame: Uint8Array): ParsedIpFragment | undefined {
  if (frame.byteLength < EthernetHeader.size + Ipv4Header.size) return;
  const bytes = frame.subarray(EthernetHeader.size);
  const header = new Ipv4Header(bytes);
  const header_length = (header.version_and_header_length & 0x0f) * 4;
  if (
    header.version_and_header_length >>> 4 !== 4 ||
    header_length < Ipv4Header.size ||
    header_length > bytes.byteLength
  )
    return;
  if (header.total_length < header_length || header.total_length > bytes.byteLength) return;
  const payload = bytes.subarray(header_length, header.total_length);
  const offset = (header.flags_and_fragment_offset & 0x1fff) * 8;
  const more_fragments = (header.flags_and_fragment_offset & 0x2000) !== 0;
  if ((offset !== 0 || more_fragments) && payload.byteLength === 0) return;
  if (more_fragments && payload.byteLength % 8 !== 0) return;
  if (offset + payload.byteLength > MAX_IP_PAYLOAD) return;
  return {
    source: header.source,
    destination: header.destination,
    protocol: header.protocol,
    payload,
    identification: header.identification,
    header_length,
    offset,
    more_fragments,
  };
}

export interface IPv4HostOptions {
  /** The host's Ethernet address. Defaults to a random local unicast one. */
  macAddress?: MacAddress;
}

/**
 * Puts an IPv4 host on an Ethernet network at `cidr`, e.g. `192.0.2.1/24`.
 * It answers ARP and pings for its address and resolves on-link peers by ARP,
 * speaks TCP and UDP to them, and can take over traffic that peers route
 * through it: frames addressed to its MAC but to another IP.
 */
export function ipv4Host(
  lan: EthernetNetwork,
  cidr: string,
  options: IPv4HostOptions = {},
): IPv4Host {
  const { ip: address, prefixLength, mask } = parseCidr(cidr);
  const network = (address & mask) >>> 0;
  const directed_broadcast = (network | ~mask) >>> 0;
  if (address === 0 || address === BROADCAST_IP) {
    throw new TypeError(`invalid IPv4 host address: ${cidr}`);
  }
  if (prefixLength < 31 && (address === network || address === directed_broadcast)) {
    throw new TypeError(`${cidr} names the network or its broadcast address, not a host`);
  }
  const macAddress = device_mac(options.macAddress);
  const reassembler = new Reassembler();
  let identification = 0;
  let closed = false;

  function is_broadcast(destination: number) {
    return (
      destination === BROADCAST_IP || (prefixLength < 31 && destination === directed_broadcast)
    );
  }

  function ip_frame(
    mac: MacAddress,
    source: number,
    destination: number,
    protocol: number,
    payload: Uint8Array,
    id: number,
    flags_and_fragment_offset: number,
  ) {
    const frame = new Uint8Array(EthernetHeader.size + Ipv4Header.size + payload.byteLength);
    const view = new DataView(frame.buffer);
    EthernetHeader.set(view, 0, {
      destination: [...mac],
      source: [...macAddress],
      type: EthernetType.IPv4,
    });
    Ipv4Header.set(view, EthernetHeader.size, {
      version_and_header_length: 0x45,
      type_of_service: 0,
      total_length: Ipv4Header.size + payload.byteLength,
      identification: id,
      flags_and_fragment_offset,
      time_to_live: 64,
      protocol,
      header_checksum: 0,
      source,
      destination,
    });
    const header = frame.subarray(EthernetHeader.size, EthernetHeader.size + Ipv4Header.size);
    new Ipv4Header(header).header_checksum = checksum(header);
    frame.set(payload, EthernetHeader.size + Ipv4Header.size);
    return frame;
  }

  async function send(
    mac: MacAddress,
    source: number,
    destination: number,
    protocol: number,
    payload: Uint8Array,
    segment_size?: number,
  ) {
    if (closed) throw new Error("IPv4 host is closed");
    if (payload.byteLength > MAX_IP_PAYLOAD) throw new RangeError("IPv4 payload is too large");
    const id = identification++ & 0xffff;
    if (segment_size !== undefined || payload.byteLength <= IP_FRAGMENT_PAYLOAD) {
      // TCP segmentation belongs to the link. Never fragment it at IP.
      const frame = ip_frame(mac, source, destination, protocol, payload, id, 0x4000);
      if (segment_size !== undefined) await port.sendLarge!(frame, segment_size);
      else await port.send(frame);
      return;
    }
    for (let offset = 0; offset < payload.byteLength; offset += IP_FRAGMENT_PAYLOAD) {
      const end = Math.min(offset + IP_FRAGMENT_PAYLOAD, payload.byteLength);
      await port.send(
        ip_frame(
          mac,
          source,
          destination,
          protocol,
          payload.subarray(offset, end),
          id,
          (end < payload.byteLength ? 0x2000 : 0) | (offset / 8),
        ),
      );
    }
  }

  const arp = new Arp({ address, macAddress, send: (frame) => port.send(frame) });

  const ip: IpLayer<number> = {
    name: "IPv4",
    address,
    mss: ETHERNET_MTU - Ipv4Header.size - 20,
    defaultMss: 536,
    parse: ipv4Number,
    format: ipv4String,
    pseudoHeader(source, destination, protocol, length) {
      const pseudo = new Uint8Array(PseudoHeader.size);
      const value = { source, destination, zero: 0, protocol, length };
      PseudoHeader.set(new DataView(pseudo.buffer), 0, value);
      return pseudo;
    },
    send,
    canOffload: (peer) => !!port.sendLarge && large_peers.has(peer.signal),
    isBroadcast: is_broadcast,
    resolve(destination: number, signal?: AbortSignal): Promise<LinkPeer> {
      if (closed) return Promise.reject(new Error("IPv4 host is closed"));
      if (destination === address) {
        return Promise.reject(new Error(`${ipv4String(destination)} is this host`));
      }
      if (is_broadcast(destination) || destination === 0) {
        return Promise.reject(new Error(`cannot connect to ${ipv4String(destination)}`));
      }
      if ((destination & mask) >>> 0 !== network) {
        return Promise.reject(new Error(`${ipv4String(destination)} is not on ${cidr}`));
      }
      return arp.resolve(destination, signal);
    },
  };
  const tcp = new TcpLayer(ip);
  const udp = new UdpLayer(ip);

  function receive(frame: Uint8Array, signal: AbortSignal) {
    if (closed || signal.aborted || frame.byteLength < EthernetHeader.size) return;
    const ethernet = new EthernetHeader(frame);
    // FixedArray creates live accessors for every byte. Here we only compare or copy.
    const destination_mac = frame.subarray(0, 6);
    const mac_broadcast = macEqual(destination_mac, BROADCAST_MAC);
    // A switch floods frames for unknown MACs; they are not for us.
    if (!mac_broadcast && !macEqual(destination_mac, macAddress)) return;
    const source_mac = [...frame.subarray(6, 12)] as unknown as MacAddress;
    if (macEqual(source_mac, macAddress) || source_mac[0]! & 1) return;
    if (ethernet.type === EthernetType.ARP) {
      arp.receive(frame, signal);
      return;
    }
    if (ethernet.type !== EthernetType.IPv4) return;
    const fragment = parse_ip(frame);
    if (!fragment) return;
    const local = fragment.destination === address;
    const broadcast = is_broadcast(fragment.destination);
    // A broadcast frame carries only broadcast or our own traffic; a unicast
    // frame to our MAC may also be routed through us. Multicast is unhandled.
    if (mac_broadcast && !local && !broadcast) return;
    if ((fragment.destination & 0xf0000000) >>> 0 === 0xe0000000) return;
    const payload = reassembler.add(
      {
        key: `${fragment.source}:${fragment.destination}:${fragment.protocol}:${fragment.identification}`,
        offset: fragment.offset,
        more: fragment.more_fragments,
        payload: fragment.payload,
        // The rebuilt packet's length has to fit its header.
        limit: 0xffff - fragment.header_length,
      },
      signal,
    );
    if (!payload) return;
    const packet: IpPacket<number> = {
      source: fragment.source,
      destination: fragment.destination,
      payload,
      mac: source_mac,
      signal,
      local,
      broadcast: broadcast || mac_broadcast,
    };
    if (fragment.protocol === IpProtocol.TCP) tcp.receive(packet);
    else if (fragment.protocol === IpProtocol.UDP) udp.receive(packet);
    else if (fragment.protocol === IpProtocol.ICMP) answer_echo(ip, packet);
  }

  // The switch may deliver a frame within the sender's own `send` call. A
  // turn of its own per frame keeps a reply from re-entering the sender's
  // stack mid-update, and the promise still holds back a unicast sender.
  const deliver = (frame: Uint8Array, signal: AbortSignal) =>
    Promise.resolve().then(() => receive(frame, signal));
  // Taking large frames whole costs a guest's bulk TCP one frame and one ACK
  // per 64 KiB at best, not one per 1460 bytes.
  large_receivers.add(deliver);
  const port: EthernetPort = lan.addPort(deliver);

  function connect(destination: string, options: TcpConnectOptions): Promise<TcpConnection>;
  function connect(destination: string, options: UdpConnectOptions): Promise<UdpConnection>;
  async function connect(
    destination: string,
    options: TcpConnectOptions | UdpConnectOptions,
  ): Promise<TcpConnection | UdpConnection> {
    const target = ipv4Number(destination);
    if (options.transport === "udp") return udp.connect(target, options.port, options.signal);
    return tcp.connect(target, options.port, options.signal);
  }

  function close() {
    if (closed) return;
    tcp.close();
    udp.close();
    closed = true;
    arp.close();
    reassembler.close();
    port.close();
  }

  return {
    address: ipv4String(address),
    prefixLength,
    macAddress,
    connect,
    listenTcp: (local_port, handler) => tcp.listen(local_port, handler),
    bindUdp: (local_port, handler) => udp.bind(local_port, handler),
    forwardTcp: (handler) => tcp.forward(handler),
    forwardUdp: (handler) => udp.forward(handler),
    close,
    [dispose]: close,
  };
}
