// SPDX-License-Identifier: MIT

import { Bytes, Struct, U16BE } from "../bytes/index.ts";
import type { MacAddress } from "../devices/net.ts";
import {
  GATEWAY_ADDRESS,
  GATEWAY_IP,
  IpProtocol,
  ipv4_number,
  valid_port,
  type Attachment,
  type NetworkAddress,
  type ParsedIpPacket,
} from "./ip.ts";

/** Host-facing UDP streams retain at most this many datagrams, then tail-drop. */
const UDP_READABLE_QUEUE_CAP = 64;

class UdpHeader extends Struct({
  source_port: U16BE,
  destination_port: U16BE,
  length: U16BE,
  header_checksum: U16BE,
}) {}

/**
 * A UDP channel between the host and a guest. Each write to `writable` is
 * one datagram.
 */
export interface UdpConnection {
  /**
   * Datagrams from the guest. The queue retains at most 64 datagrams and
   * drops new arrivals while full.
   */
  readonly readable: ReadableStream<Uint8Array>;
  /** One write per datagram to the guest. */
  readonly writable: WritableStream<Uint8Array>;
  /** The host side of the channel. */
  readonly localAddr: NetworkAddress;
  /** The guest side of the channel. */
  readonly remoteAddr: NetworkAddress;
  /** Closes the channel. */
  close(): void;
}

export interface UdpConnectOptions {
  /** The guest's address on the network, e.g. `attachment.address`. */
  hostname: string;
  port: number;
  transport: "udp";
}

export interface ParsedUdpDatagram {
  source_port: number;
  destination_port: number;
  payload: Uint8Array;
}

interface UdpFlow {
  readonly key: string;
  readonly guest: Attachment;
  readonly guest_port: number;
  readonly host_port: number;
  readonly readable: ReadableStream<Uint8Array>;
  controller: ReadableStreamDefaultController<Uint8Array>;
  closed: boolean;
}

function udp_key(guest_ip: number, guest_port: number, host_port: number) {
  return `${guest_ip}:${guest_port}:${host_port}`;
}

function parse_udp(payload: Uint8Array): ParsedUdpDatagram | undefined {
  if (payload.byteLength < UdpHeader.size) return;
  const header = new UdpHeader(payload);
  if (header.length < UdpHeader.size || header.length > payload.byteLength) return;
  return {
    source_port: header.source_port,
    destination_port: header.destination_port,
    payload: payload.subarray(UdpHeader.size, header.length),
  };
}

export function udp_datagram(source_port: number, destination_port: number, payload: Uint8Array) {
  const datagram = new Bytes(UdpHeader.size + payload.byteLength);
  datagram.alloc(UdpHeader).value = {
    source_port,
    destination_port,
    length: UdpHeader.size + payload.byteLength,
    header_checksum: 0,
  };
  datagram.append(payload);
  return datagram.array;
}

/** What UDP needs from the network that it runs on. */
interface UdpOptions {
  readonly attachments: ReadonlyMap<number, Attachment>;
  allocate_port(in_use: (port: number) => boolean): number;
  send_ip(
    destination_mac: MacAddress,
    source_ip: number,
    destination_ip: number,
    protocol: number,
    payload: Uint8Array,
  ): Promise<void>;
  receive_dns(guest: Attachment, datagram: ParsedUdpDatagram): Promise<void>;
}

/** The host's side of every UDP channel on one network. */
export function udp_endpoint({ attachments, allocate_port, send_ip, receive_dns }: UdpOptions) {
  const udp_flows = new Map<string, UdpFlow>();

  function receive_udp(ip: ParsedIpPacket) {
    const datagram = parse_udp(ip.payload);
    if (!datagram) return;
    const guest = attachments.get(ip.source);
    if (!guest) return;
    if (ip.destination === GATEWAY_IP && datagram.destination_port === 53) {
      void receive_dns(guest, datagram);
      return;
    }
    if (ip.destination !== GATEWAY_IP) return;
    const flow = udp_flows.get(udp_key(ip.source, datagram.source_port, datagram.destination_port));
    if (flow && (flow.controller.desiredSize ?? 0) > 0) {
      flow.controller.enqueue(datagram.payload.slice());
    }
  }

  function connect_udp(options: UdpConnectOptions): Promise<UdpConnection> {
    if (!valid_port(options.port)) return Promise.reject(new TypeError("invalid UDP port"));
    let address: number;
    try {
      address = ipv4_number(options.hostname);
    } catch (error) {
      return Promise.reject(error);
    }
    const guest = attachments.get(address);
    if (!guest)
      return Promise.reject(new Error(`${options.hostname} is not attached to this network`));
    const host_port = allocate_port((candidate) =>
      udp_flows.has(udp_key(guest.ip, options.port, candidate)),
    );
    const key = udp_key(guest.ip, options.port, host_port);
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const readable = new ReadableStream<Uint8Array>(
      {
        start(value) {
          controller = value;
        },
        cancel() {
          close();
        },
      },
      {
        highWaterMark: UDP_READABLE_QUEUE_CAP,
        size() {
          return 1;
        },
      },
    );
    const flow: UdpFlow = {
      key,
      guest,
      guest_port: options.port,
      host_port,
      readable,
      controller,
      closed: false,
    };
    udp_flows.set(key, flow);
    const close = () => {
      if (flow.closed) return;
      flow.closed = true;
      udp_flows.delete(key);
      try {
        controller.close();
      } catch {
        // The stream was already cancelled.
      }
    };
    const writable = new WritableStream<Uint8Array>({
      async write(payload) {
        if (flow.closed) throw new Error("UDP connection is closed");
        const datagram = udp_datagram(host_port, options.port, payload);
        await send_ip(guest.mac_address, GATEWAY_IP, guest.ip, IpProtocol.UDP, datagram);
      },
      close,
      abort: close,
    });
    return Promise.resolve({
      readable,
      writable,
      localAddr: { transport: "udp", hostname: GATEWAY_ADDRESS, port: host_port },
      remoteAddr: { transport: "udp", hostname: guest.address, port: options.port },
      close,
    });
  }

  function close_udp_flows(guest?: Attachment) {
    for (const flow of udp_flows.values()) {
      if (guest && flow.guest !== guest) continue;
      flow.closed = true;
      udp_flows.delete(flow.key);
      flow.controller.close();
    }
  }

  return { receive_udp, connect_udp, close_udp_flows };
}
