// SPDX-License-Identifier: MIT

/** In-memory Ethernet and IP networking, usable with or without a VM. */
export { ethernetNetwork } from "./ethernet.ts";
export type { EthernetNetwork, EthernetPort, MacAddress } from "../internal/ethernet.ts";
export { ipv4Host, type IPv4HostOptions } from "./ipv4.ts";
export { ipv6Host, type IPv6HostOptions } from "./ipv6.ts";
export type {
  Binding,
  IPHost,
  IPv4Host,
  IPv6Host,
  NetworkAddress,
  TcpConnection,
  TcpConnectOptions,
  TcpHandler,
  TcpSession,
  UdpConnection,
  UdpConnectOptions,
  UdpDatagram,
  UdpHandler,
  UdpSession,
} from "./types.ts";
export { dhcpServer, type DhcpServer, type DhcpServerOptions } from "./dhcp.ts";
export {
  dnsServer,
  type DnsRecord,
  type DnsRecordType,
  type DnsResolver,
  type DnsServer,
} from "./dns.ts";
export { httpToFetch } from "./http-to-fetch.ts";
export type { GuestWebSocketEvent, GuestWebSocketOptions } from "./guest-websocket.ts";
export { fetchToHttp, type HttpHandler } from "./fetch-to-http.ts";
