// SPDX-License-Identifier: MIT

import { resolve } from "node:dns/promises";
import { isIPv6 } from "node:net";
import {
  dhcpServer,
  type DnsRecord,
  type DnsResolver,
  dnsServer,
  type EthernetNetwork,
  ethernetNetwork,
  ipv4Host,
  ipv6Host,
  type TcpSession,
  type UdpSession,
} from "../network/index.ts";
import { ipv6Number } from "../network/inet.ts";
import { nodeTcpProxy, nodeUdpProxy } from "./network.ts";
import { dispose } from "../internal/disposal.ts";

/** The gateway: DHCP and DNS server, and egress for the guest. */
const GATEWAY = "192.0.2.1";

/**
 * A unique local IPv6 network (RFC 4193). Programs prefer IPv4 to a source
 * address like this one, so they use IPv6 only for hosts with nothing else.
 */
function local_ipv6_network() {
  const bytes = crypto.getRandomValues(new Uint8Array(5));
  const id = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `fd${id.slice(0, 2)}:${id.slice(2, 6)}:${id.slice(6)}::1/64`;
}

/** Asks the host's name servers. */
export const host_dns: DnsResolver = async (name, type) => {
  try {
    const records = (await resolve(name, type)) as DnsRecord["data"][];
    return records.map((data) => ({ type, data }) as DnsRecord);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOTFOUND") return undefined;
    if (code === "ENODATA") return [];
    throw error;
  }
};

/** Whether an address is in 127.0.0.0/8 or 0.0.0.0/8, is ::1 or ::, or is one of the former as IPv6. */
function is_loopback(hostname: string) {
  if (!isIPv6(hostname)) return /^(0|127)\./.test(hostname);
  const address = ipv6Number(hostname);
  const mapped = address >> 32n === 0xffffn;
  return address <= 1n || (mapped && [0n, 127n].includes((address >> 24n) & 0xffn));
}

/**
 * Refuses the addresses that mean this host itself. Linux connects 0.0.0.0/8
 * and :: to loopback too. Programs listen there to stay private to the host,
 * and root in a guest can route any address to the gateway.
 */
function except_loopback<T extends TcpSession | UdpSession>(
  proxy: (session: T) => void | PromiseLike<void>,
) {
  return (session: T) => {
    const { hostname } = session.target;
    if (is_loopback(hostname)) throw new Error(`${hostname} is the host's loopback`);
    return proxy(session);
  };
}

/**
 * A private network whose only router proxies TCP and UDP through the host's
 * sockets, answers DHCP, and answers DNS from the host's resolver. Guests get
 * an IPv6 address too, and reach IPv6 hosts if this one can. Closing the
 * network closes the router with it.
 *
 * A guest reaches what this process can, except the host's loopback. To let it
 * reach a server there, build a router whose `forwardTcp()` handler picks the
 * address to connect to.
 *
 * @example Give a machine the host's network
 * ```ts
 * const network = natNetwork();
 * const nic = networkDevice(network, { dhcp: true });
 * ```
 */
export function natNetwork(): EthernetNetwork {
  const lan = ethernetNetwork();
  const router = ipv4Host(lan, `${GATEWAY}/24`);
  const dhcp = dhcpServer(router, { gateway: router.address, dns: [router.address] });
  const dns = dnsServer(router, host_dns);
  const udp = router.forwardUdp(except_loopback(nodeUdpProxy()));
  const proxy = router.forwardTcp(except_loopback(nodeTcpProxy()));
  const router6 = ipv6Host(lan, local_ipv6_network(), { router: true });
  router6.forwardUdp(except_loopback(nodeUdpProxy()));
  router6.forwardTcp(except_loopback(nodeTcpProxy()));
  const close = () => {
    router6.close();
    proxy.close();
    udp.close();
    dns.close();
    dhcp.close();
    router.close();
    lan.close();
  };
  return { addPort: lan.addPort, close, [dispose]: close };
}
