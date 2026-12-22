// SPDX-License-Identifier: MIT

import { resolve4 } from "node:dns/promises";
import {
  dhcpServer,
  dnsServer,
  type EthernetNetwork,
  ethernetNetwork,
  ipv4Host,
} from "../network/index.ts";
import { nodeTcpProxy, nodeUdpProxy } from "./network.ts";

/** The gateway: the host's loopback, DHCP and DNS server, and egress for the guest. */
const GATEWAY = "192.0.2.1";

/**
 * A private network whose only router proxies TCP and UDP through the host's
 * sockets, answers DHCP, answers DNS from the host's resolver, and stands in
 * for the host's loopback. Closing the network closes the router with it.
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
  const dns = dnsServer(router, {
    async resolve4(hostname) {
      try {
        return await resolve4(hostname);
      } catch (error) {
        // A name with no address answers empty, so the guest fails at once.
        const { code } = error as NodeJS.ErrnoException;
        if (code === "ENOTFOUND" || code === "ENODATA") return [];
        throw error;
      }
    },
  });
  const udp = router.forwardUdp(nodeUdpProxy({ loopback: router.address }));
  const proxy = router.forwardTcp(nodeTcpProxy({ loopback: router.address }));
  const close = () => {
    proxy.close();
    udp.close();
    dns.close();
    dhcp.close();
    router.close();
    lan.close();
  };
  return { addPort: lan.addPort, close, [Symbol.dispose]: close };
}
