// SPDX-License-Identifier: MIT

import { Bytes, Struct, U16BE, U32BE, U8 } from "../bytes/index.ts";
import type { EthernetNetwork, EthernetPort, MacAddress } from "../devices/net.ts";
import { arp_endpoint } from "./arp.ts";
import { EthernetHeader, EthernetType } from "./ethernet.ts";
import { checksum, IpProtocol, type Attachment, type ParsedIpPacket } from "./ip.ts";
import { tcp_endpoint, type TcpSession } from "./tcp.ts";
import { udp_endpoint, type ParsedUdpDatagram } from "./udp.ts";

const GATEWAY_MAC: MacAddress = [0x02, 0, 0, 0, 0, 1];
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

interface ParsedIpFragment extends ParsedIpPacket {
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
  readonly source: number;
  readonly destination: number;
  readonly protocol: number;
  readonly fragments: IpFragment[];
  readonly timeout: ReturnType<typeof setTimeout>;
  total_length?: number;
}

function parse_ip(frame: Uint8Array): ParsedIpFragment | undefined {
  if (frame.byteLength < EthernetHeader.size + Ipv4Header.size) return;
  if (new EthernetHeader(frame).type !== EthernetType.IPv4) return;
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

/** What the host needs from the network that it runs on. */
interface Ipv4HostOptions {
  readonly attachments: ReadonlyMap<number, Attachment>;
  connectTcp(session: TcpSession): void | PromiseLike<void>;
  receive_dns(guest: Attachment, datagram: ParsedUdpDatagram): Promise<void>;
}

/** The host's end of a network: the gateway that guests send IPv4 packets to. */
export function ipv4_host(
  ethernet: EthernetNetwork,
  { attachments, connectTcp, receive_dns }: Ipv4HostOptions,
) {
  const { receive_tcp, connect_tcp, abort_tcp_flows } = tcp_endpoint({
    attachments,
    allocate_port,
    send_ip,
    connectTcp,
  });
  const { receive_udp, connect_udp, close_udp_flows } = udp_endpoint({
    attachments,
    allocate_port,
    send_ip,
    receive_dns,
  });
  const { receive_arp } = arp_endpoint({
    mac_address: GATEWAY_MAC,
    send: (frame) => gateway.send(frame),
  });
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
      source: [...GATEWAY_MAC],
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
      await gateway.send(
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
      await gateway.send(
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

  function reassemble_ip(fragment: ParsedIpFragment): ParsedIpPacket | undefined {
    const key = ip_reassembly_key(fragment);
    if (fragment.offset === 0 && !fragment.more_fragments) {
      discard_ip_reassembly(key);
      return fragment;
    }
    let reassembly = ip_reassemblies.get(key);
    if (!reassembly) {
      if (ip_reassemblies.size === MAX_IP_REASSEMBLIES) {
        discard_ip_reassembly(ip_reassemblies.keys().next().value!);
      }
      reassembly = {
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
    };
  }

  function receive_frame(frame: Uint8Array) {
    receive_arp(frame);
    // A switch also passes on frames for guests that it does not know.
    const { destination } = new EthernetHeader(frame);
    if (destination.some((byte, index) => byte !== GATEWAY_MAC[index])) return;
    const fragment = parse_ip(frame);
    if (!fragment) return;
    const ip = reassemble_ip(fragment);
    if (!ip) return;
    const source_mac = new EthernetHeader(frame).source as unknown as MacAddress;
    if (ip.protocol === IpProtocol.TCP) receive_tcp(ip, source_mac);
    else if (ip.protocol === IpProtocol.UDP) receive_udp(ip);
  }

  const gateway: EthernetPort = ethernet.addPort(receive_frame);

  /** Ends everything that `guest` has with the host. */
  function detach(error: Error, guest: Attachment) {
    abort_tcp_flows(error, guest);
    close_udp_flows(guest);
    for (const [key, reassembly] of ip_reassemblies) {
      if (reassembly.source === guest.ip) discard_ip_reassembly(key);
    }
  }

  function close(error: Error) {
    abort_tcp_flows(error);
    close_udp_flows();
    for (const key of ip_reassemblies.keys()) discard_ip_reassembly(key);
    gateway.close();
  }

  return { connect_tcp, connect_udp, send_ip, detach, close };
}
