// SPDX-License-Identifier: MIT

import { resolve } from "node:dns/promises";
import {
  dhcpServer,
  type DnsRecord,
  type DnsResolver,
  dnsServer,
  type EthernetNetwork,
  ethernetNetwork,
  ipv4Host,
} from "../network/index.ts";
import { nodeTcpProxy, nodeUdpProxy } from "./network.ts";
import { dispose } from "../internal/disposal.ts";

/** The gateway: DHCP and DNS server, and egress for the guest. */
const GATEWAY = "192.0.2.1";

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

/**
 * A private network whose only router proxies TCP and UDP through the host's
 * sockets, answers DHCP, and answers DNS from the host's resolver. Closing the
 * network closes the router with it.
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
  const udp = router.forwardUdp(nodeUdpProxy());
  const proxy = router.forwardTcp(nodeTcpProxy());
  const close = () => {
    proxy.close();
    udp.close();
    dns.close();
    dhcp.close();
    router.close();
    lan.close();
  };
  return { addPort: lan.addPort, close, [dispose]: close };
}
