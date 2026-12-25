export type { DnsRecord, DnsRecordType, DnsResolver } from "./dns.ts";
export { guestFetchHandler, type GuestRequest } from "./fetch-to-http.ts";
export { hostFetchNetwork } from "./http-to-fetch.ts";
export type { NetworkAddress } from "./ip.ts";
export {
  createNetwork,
  type Network,
  type NetworkAttachment,
  type NetworkOptions,
} from "./network.ts";
export type { TcpConnection, TcpConnectOptions, TcpSession } from "./tcp.ts";
export type { UdpConnection, UdpConnectOptions } from "./udp.ts";
