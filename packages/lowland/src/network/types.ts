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

/** A TCP byte stream. Close the writer for a half-close, or the connection to reset it. */
export type TcpConnection = Connection<"tcp">;

/** Each chunk is one datagram. The receive queue drops arrivals when full. */
export type UdpConnection = Connection<"udp">;

export interface TcpConnectOptions {
  readonly port: number;
  readonly transport?: "tcp";
  /** Cancels a pending connect and resets an established connection. */
  readonly signal?: AbortSignal;
}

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

/** First read, write or writable close accepts the connection. Throw before
 * then to refuse it. Each direction can finish independently. */
export type TcpSession = Session;

/** A flow of datagrams between a single pair of addresses and ports.
 * Each stream chunk is a complete datagram. Idle flows expire. */
export type UdpSession = Session;

export type TcpHandler = (session: TcpSession) => void | PromiseLike<void>;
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

/** An IP peer on an Ethernet network. Owns its port and bindings. */
export interface IPHost extends Disposable {
  readonly address: string;
  readonly prefixLength: number;
  readonly macAddress: MacAddress;
  /** Open a TCP connection to a numeric address on this subnet. */
  connect(address: string, options: TcpConnectOptions): Promise<TcpConnection>;
  /** Exchange datagrams with one UDP peer on this subnet. */
  connect(address: string, options: UdpConnectOptions): Promise<UdpConnection>;
  /** Accept connections to a local TCP port. */
  listenTcp(port: number, handler: TcpHandler): Binding;
  /** Receive datagrams to a local UDP port, including broadcasts. */
  bindUdp(port: number, handler: (packet: UdpDatagram) => void | PromiseLike<void>): Binding;
  /** Handle TCP connections to other addresses sent through this host. */
  forwardTcp(handler: TcpHandler): Binding;
  /** Handle UDP flows to other addresses sent through this host. */
  forwardUdp(handler: UdpHandler): Binding;
  close(): void;
}

/** An IPv4 peer on an Ethernet network, created by `ipv4Host`. */
export type IPv4Host = IPHost;

/** An IPv6 peer on an Ethernet network, created by `ipv6Host`. */
export interface IPv6Host extends IPHost {
  /**
   * The address that Linux gives a network card in this host's prefix, once
   * the host is its router. Unlike a DHCP lease, it follows from the card.
   */
  addressOf(client: { readonly macAddress: MacAddress }): string;
}
