// SPDX-License-Identifier: MIT

import { Bytes, Struct, U16BE } from "../bytes/index.ts";
import type { MacAddress } from "../devices/net.ts";
import {
  IpProtocol,
  ipv4_number,
  ipv4_string,
  valid_port,
  type LinkPeer,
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

interface ParsedUdpDatagram {
  source_port: number;
  destination_port: number;
  payload: Uint8Array;
}

/** Takes each datagram to one port, and may answer it. */
export type UdpHandler = (
  payload: Uint8Array,
  reply: (payload: Uint8Array) => Promise<void>,
) => void;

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

function udp_datagram(source_port: number, destination_port: number, payload: Uint8Array) {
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

/** What UDP needs from the host that it runs on. */
interface UdpOptions {
  readonly ip: number;
  allocate_port(in_use: (port: number) => boolean): number;
  resolve(target: number, signal: AbortSignal): Promise<LinkPeer>;
  send_ip(
    destination_mac: MacAddress,
    source_ip: number,
    destination_ip: number,
    protocol: number,
    payload: Uint8Array,
  ): Promise<void>;
}

/** The host's side of every UDP channel on one network. */
export function udp_endpoint({ ip, allocate_port, resolve, send_ip }: UdpOptions) {
  const udp_flows = new Map<string, ReadableStreamDefaultController<Uint8Array>>();
  const udp_handlers = new Map<number, UdpHandler>();

  function receive_udp({ source, destination, payload, peer }: ParsedIpPacket) {
    const datagram = parse_udp(payload);
    if (!datagram || destination !== ip) return;
    const { source_port, destination_port } = datagram;
    const handler = udp_handlers.get(destination_port);
    if (handler) {
      handler(datagram.payload, (answer) => {
        const reply = udp_datagram(destination_port, source_port, answer);
        return send_ip(peer.mac, ip, source, IpProtocol.UDP, reply);
      });
      return;
    }
    const flow = udp_flows.get(udp_key(source, source_port, destination_port));
    if (flow && (flow.desiredSize ?? 0) > 0) flow.enqueue(datagram.payload.slice());
  }

  /** Has `handler` take every datagram to the host's own `port`. */
  function bind_udp(port: number, handler: UdpHandler) {
    udp_handlers.set(port, handler);
  }

  /** The channel closes when `signal` aborts. */
  async function connect_udp(
    options: UdpConnectOptions,
    signal: AbortSignal,
  ): Promise<UdpConnection> {
    if (!valid_port(options.port)) throw new TypeError("invalid UDP port");
    const guest_ip = ipv4_number(options.hostname);
    const host_port = allocate_port((candidate) =>
      udp_flows.has(udp_key(guest_ip, options.port, candidate)),
    );
    const key = udp_key(guest_ip, options.port, host_port);
    const channel = new AbortController();
    const close = () => {
      if (channel.signal.aborted) return;
      channel.abort(new Error("UDP connection is closed"));
      udp_flows.delete(key);
      signal.removeEventListener("abort", close);
      try {
        controller.close();
      } catch {
        // The stream was already cancelled.
      }
    };
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const readable = new ReadableStream<Uint8Array>(
      {
        start(value) {
          controller = value;
        },
        cancel: close,
      },
      {
        highWaterMark: UDP_READABLE_QUEUE_CAP,
        size() {
          return 1;
        },
      },
    );
    udp_flows.set(key, controller);
    signal.addEventListener("abort", close);
    const writable = new WritableStream<Uint8Array>({
      start(controller) {
        // Unlike `abort()`, this does not wait for a write that is still going on.
        controller.signal.addEventListener("abort", close);
      },
      async write(payload) {
        channel.signal.throwIfAborted();
        const datagram = udp_datagram(host_port, options.port, payload);
        const guest = await resolve(guest_ip, channel.signal).catch(() => undefined);
        channel.signal.throwIfAborted();
        // Without an answer the datagram is lost, but the next one may arrive.
        if (guest) await send_ip(guest.mac, ip, guest_ip, IpProtocol.UDP, datagram);
      },
      close,
    });
    return {
      readable,
      writable,
      localAddr: { transport: "udp", hostname: ipv4_string(ip), port: host_port },
      remoteAddr: { transport: "udp", hostname: options.hostname, port: options.port },
      close,
    };
  }

  return { receive_udp, bind_udp, connect_udp };
}
