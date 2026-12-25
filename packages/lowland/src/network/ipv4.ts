// SPDX-License-Identifier: MIT

import { Bytes, Struct, U16BE, U32BE, U8 } from "../bytes/index.ts";
import type { EthernetPort, MacAddress } from "../devices/net.ts";
import { arp_endpoint } from "./arp.ts";
import { EthernetHeader, EthernetType } from "./ethernet.ts";
import { echo_reply } from "./icmp.ts";
import { checksum, IpProtocol, type LinkPeer, type ParsedIpPacket } from "./ip.ts";
import { tcp_endpoint, type TcpSession } from "./tcp.ts";
import { udp_endpoint } from "./udp.ts";

const ETHERNET_MTU = 1500;
const IP_REASSEMBLY_TIMEOUT_MS = 60_000;
const MAX_IP_REASSEMBLIES = 64;
const MAX_IP_FRAGMENTS = 64;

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

const MAX_IP_PAYLOAD = 0xffff - Ipv4Header.size;
const IP_FRAGMENT_PAYLOAD = Math.floor((ETHERNET_MTU - Ipv4Header.size) / 8) * 8;

interface ParsedIpFragment extends Omit<ParsedIpPacket, "peer"> {
  identification: number;
  header_length: number;
  offset: number;
  more_fragments: boolean;
}

interface IpFragment {
  offset: number;
  payload: Uint8Array;
}

interface IpReassembly {
  readonly port: AbortSignal;
  readonly source: number;
  readonly destination: number;
  readonly protocol: number;
  readonly fragments: IpFragment[];
  readonly timeout: ReturnType<typeof setTimeout>;
  total_length?: number;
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

/** A switch that also says which of its ports sent a frame. */
interface Ipv4Link {
  /** `port` is the same for every frame from one port, and aborts when that closes. */
  addPort(receive: (frame: Uint8Array, port: AbortSignal) => void): EthernetPort;
}

interface Ipv4HostOptions {
  readonly ip: number;
  readonly mac_address: MacAddress;
  /**
   * Handles every TCP connection that a guest opens through the host, or to
   * a port of the host that nothing listens on.
   */
  connectTcp(session: TcpSession): void | PromiseLike<void>;
}

/**
 * An IPv4 host on a switch. It answers pings, talks TCP and UDP to others on
 * the switch, and is the gateway for their TCP connections to everyone else.
 */
export function ipv4_host(link: Ipv4Link, { ip, mac_address, connectTcp }: Ipv4HostOptions) {
  const { receive_arp, resolve, forget_peers } = arp_endpoint({
    ip,
    mac_address,
    send: (frame) => switch_port.send(frame),
  });
  const { receive_tcp, listen_tcp, connect_tcp, abort_tcp_flows } = tcp_endpoint({
    ip,
    allocate_port,
    resolve,
    send_ip,
    connectTcp,
  });
  const { receive_udp, bind_udp, connect_udp } = udp_endpoint({
    ip,
    allocate_port,
    resolve,
    send_ip,
  });
  const known_ports = new WeakSet<AbortSignal>();
  const ip_reassemblies = new Map<string, IpReassembly>();
  let next_port = 49152;
  let ip_identifier = 0;

  function allocate_port(in_use: (port: number) => boolean) {
    for (let attempts = 0; attempts < 65535 - 49152; attempts++) {
      const port = next_port;
      next_port = port === 65535 ? 49152 : port + 1;
      if (!in_use(port)) return port;
    }
    throw new Error("no network ports available");
  }

  function ip_packet(
    destination_mac: MacAddress,
    source_ip: number,
    destination_ip: number,
    protocol: number,
    payload: Uint8Array,
    identification: number,
    flags_and_fragment_offset: number,
  ) {
    const frame = new Bytes(EthernetHeader.size + Ipv4Header.size + payload.byteLength);
    frame.alloc(EthernetHeader).value = {
      destination: [...destination_mac],
      source: [...mac_address],
      type: EthernetType.IPv4,
    };
    const allocated = frame.alloc(Ipv4Header);
    allocated.value = {
      version_and_header_length: 0x45,
      type_of_service: 0,
      total_length: Ipv4Header.size + payload.byteLength,
      identification,
      flags_and_fragment_offset,
      time_to_live: 64,
      protocol,
      header_checksum: 0,
      source: source_ip,
      destination: destination_ip,
    };
    allocated.value.header_checksum = checksum(
      frame.array.subarray(EthernetHeader.size, EthernetHeader.size + Ipv4Header.size),
    );
    frame.append(payload);
    return frame.array;
  }

  async function send_ip(
    destination_mac: MacAddress,
    source_ip: number,
    destination_ip: number,
    protocol: number,
    payload: Uint8Array,
  ) {
    if (payload.byteLength > MAX_IP_PAYLOAD) throw new RangeError("IPv4 payload is too large");
    const identification = ip_identifier++ & 0xffff;
    if (payload.byteLength <= IP_FRAGMENT_PAYLOAD) {
      await switch_port.send(
        ip_packet(
          destination_mac,
          source_ip,
          destination_ip,
          protocol,
          payload,
          identification,
          0x4000,
        ),
      );
      return;
    }
    for (let offset = 0; offset < payload.byteLength; offset += IP_FRAGMENT_PAYLOAD) {
      const end = Math.min(offset + IP_FRAGMENT_PAYLOAD, payload.byteLength);
      await switch_port.send(
        ip_packet(
          destination_mac,
          source_ip,
          destination_ip,
          protocol,
          payload.subarray(offset, end),
          identification,
          (end < payload.byteLength ? 0x2000 : 0) | (offset / 8),
        ),
      );
    }
  }

  function ip_reassembly_key(fragment: ParsedIpFragment) {
    return `${fragment.source}:${fragment.destination}:${fragment.protocol}:${fragment.identification}`;
  }

  function discard_ip_reassembly(key: string) {
    const reassembly = ip_reassemblies.get(key);
    if (!reassembly) return;
    clearTimeout(reassembly.timeout);
    ip_reassemblies.delete(key);
  }

  function reassemble_ip(fragment: ParsedIpFragment, peer: LinkPeer): ParsedIpPacket | undefined {
    const key = ip_reassembly_key(fragment);
    if (fragment.offset === 0 && !fragment.more_fragments) {
      discard_ip_reassembly(key);
      return { ...fragment, peer };
    }
    let reassembly = ip_reassemblies.get(key);
    if (!reassembly) {
      if (ip_reassemblies.size === MAX_IP_REASSEMBLIES) {
        discard_ip_reassembly(ip_reassemblies.keys().next().value!);
      }
      reassembly = {
        port: peer.port,
        source: fragment.source,
        destination: fragment.destination,
        protocol: fragment.protocol,
        fragments: [],
        timeout: setTimeout(() => discard_ip_reassembly(key), IP_REASSEMBLY_TIMEOUT_MS),
      };
      ip_reassemblies.set(key, reassembly);
    }

    const end = fragment.offset + fragment.payload.byteLength;
    if (
      (fragment.offset === 0 && end + fragment.header_length > 0xffff) ||
      (reassembly.total_length !== undefined && end > reassembly.total_length)
    ) {
      discard_ip_reassembly(key);
      return;
    }
    const insertion = reassembly.fragments.findIndex(
      (candidate) => fragment.offset < candidate.offset + candidate.payload.byteLength,
    );
    const next = insertion === -1 ? undefined : reassembly.fragments[insertion];
    const previous =
      insertion === -1
        ? reassembly.fragments.at(-1)
        : insertion === 0
          ? undefined
          : reassembly.fragments[insertion - 1];
    if (
      (previous && fragment.offset < previous.offset + previous.payload.byteLength) ||
      (next && end > next.offset)
    ) {
      const duplicate = reassembly.fragments.find(
        (candidate) =>
          candidate.offset === fragment.offset &&
          candidate.payload.byteLength === fragment.payload.byteLength,
      );
      if (duplicate && duplicate.payload.every((byte, index) => byte === fragment.payload[index])) {
        return;
      }
      discard_ip_reassembly(key);
      return;
    }
    if (reassembly.fragments.length === MAX_IP_FRAGMENTS) {
      discard_ip_reassembly(key);
      return;
    }
    reassembly.fragments.splice(insertion === -1 ? reassembly.fragments.length : insertion, 0, {
      offset: fragment.offset,
      payload: fragment.payload.slice(),
    });

    if (!fragment.more_fragments) {
      if (reassembly.total_length !== undefined && reassembly.total_length !== end) {
        discard_ip_reassembly(key);
        return;
      }
      if (reassembly.fragments.some((candidate) => candidate.offset >= end)) {
        discard_ip_reassembly(key);
        return;
      }
      reassembly.total_length = end;
    }
    if (reassembly.total_length === undefined || reassembly.fragments[0]?.offset !== 0) return;
    let length = 0;
    for (const candidate of reassembly.fragments) {
      if (candidate.offset !== length) return;
      length += candidate.payload.byteLength;
    }
    if (length !== reassembly.total_length) return;

    const payload = new Uint8Array(length);
    for (const candidate of reassembly.fragments) payload.set(candidate.payload, candidate.offset);
    discard_ip_reassembly(key);
    return {
      source: reassembly.source,
      destination: reassembly.destination,
      protocol: reassembly.protocol,
      payload,
      peer,
    };
  }

  /** Ends everything that came from `port`. */
  function forget_port(port: AbortSignal) {
    forget_peers(port);
    abort_tcp_flows(port);
    for (const [key, reassembly] of ip_reassemblies) {
      if (reassembly.port === port) discard_ip_reassembly(key);
    }
  }

  function receive_ip(frame: Uint8Array, peer: LinkPeer) {
    const fragment = parse_ip(frame);
    if (!fragment) return;
    const packet = reassemble_ip(fragment, peer);
    if (!packet) return;
    if (packet.protocol === IpProtocol.TCP) receive_tcp(packet);
    else if (packet.protocol === IpProtocol.UDP) receive_udp(packet);
    else if (packet.protocol === IpProtocol.ICMP && packet.destination === ip) {
      const reply = echo_reply(packet.payload);
      if (reply) void send_ip(peer.mac, ip, packet.source, IpProtocol.ICMP, reply).catch(() => {});
    }
  }

  const switch_port = link.addPort((frame, port) => {
    if (!known_ports.has(port)) {
      known_ports.add(port);
      port.addEventListener("abort", () => forget_port(port), { once: true });
    }
    const { destination, source, type } = new EthernetHeader(frame);
    const peer: LinkPeer = { mac: [...source] as unknown as MacAddress, port };
    if (type === EthernetType.ARP) receive_arp(frame, peer);
    // A switch also passes on frames for others that it does not know.
    else if (
      type === EthernetType.IPv4 &&
      destination.every((byte, index) => byte === mac_address[index])
    ) {
      receive_ip(frame, peer);
    }
  });

  return { bind_udp, listen_tcp, connect_tcp, connect_udp };
}
