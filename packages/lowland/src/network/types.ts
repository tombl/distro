// SPDX-License-Identifier: MIT

/// <reference lib="esnext.disposable" preserve="true" />

import type { MacAddress } from "../internal/ethernet.ts";

/** An address on the virtual network. The hostname is a numeric IP address. */
export interface NetworkAddress {
  readonly transport: "tcp" | "udp";
  readonly hostname: string;
  readonly port: number;
}

interface Streams {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
}

interface Connection<T extends NetworkAddress["transport"]> extends Streams {
  readonly localAddr: NetworkAddress & { readonly transport: T };
  readonly remoteAddr: NetworkAddress & { readonly transport: T };
  close(): void;
}

/** Each chunk is one datagram. The receive queue drops arrivals when full. */
export type UdpConnection = Connection<"udp">;

export interface UdpConnectOptions {
  readonly port: number;
  readonly transport: "udp";
  readonly signal?: AbortSignal;
}

interface Session extends Streams {
  /** Original numeric destination, including for forwarded traffic. */
  readonly target: { readonly hostname: string; readonly port: number };
  /** Ends outstanding work when the session is reset or its peer leaves. */
  readonly signal: AbortSignal;
}

/** A flow of datagrams between a single pair of addresses and ports.
 * Each stream chunk is a complete datagram. Idle flows expire. */
export type UdpSession = Session;

export type UdpHandler = (session: UdpSession) => void | PromiseLike<void>;

/** One UDP packet received on a bound port. */
export interface UdpDatagram {
  readonly data: Uint8Array;
  readonly source: { readonly hostname: string; readonly port: number };
  readonly target: { readonly hostname: string; readonly port: number };
  /** Ethernet source, also available before the sender has an IP address. */
  readonly macAddress: MacAddress;
  /** Aborted when the sender's Ethernet port closes. */
  readonly signal: AbortSignal;
  /** Override the destination to answer a client without an address. */
  reply(
    data: Uint8Array,
    destination?: {
      readonly hostname?: string;
      readonly port?: number;
      readonly macAddress?: MacAddress;
    },
  ): Promise<void>;
}

/** Stops accepting new traffic when closed. Existing sessions retain their own lifetime. */
export interface Binding extends Disposable {
  close(): void;
}

/** An IPv4 peer on an Ethernet network. Owns its port and bindings. */
export interface IPv4Host extends Disposable {
  readonly address: string;
  readonly prefixLength: number;
  readonly macAddress: MacAddress;
  /** Exchange datagrams with one UDP peer on this subnet. */
  connect(address: string, options: UdpConnectOptions): Promise<UdpConnection>;
  /** Receive datagrams to a local UDP port, including broadcasts. */
  bindUdp(port: number, handler: (packet: UdpDatagram) => void | PromiseLike<void>): Binding;
  /** Handle UDP flows to other addresses sent through this host. */
  forwardUdp(handler: UdpHandler): Binding;
  close(): void;
}
