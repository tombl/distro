// The network is just another set of test resources. Only the NIC is handed to Linux.
import { networkDevice } from "../../src/devices/index.ts";
import {
  dhcpServer,
  ethernetNetwork,
  ipv4Host,
  type EthernetNetwork,
  type IPv4Host,
} from "../../src/network/index.ts";
import { guest_test, type TestGuest } from "./fixture.ts";
import { network_test } from "./assets.ts";
import type { TestContext } from "node:test";
import { once } from "node:events";
import { createConnection } from "node:net";
import { Duplex } from "node:stream";

/** One TCP handler invocation, observed from the host. */
export interface OutboundSession {
  readonly target: { readonly hostname: string; readonly port: number };
  readonly signal: AbortSignal;
  /** How each direction's `pipeTo` ended: guest to host, then host to guest. */
  readonly pipes: Promise<PromiseSettledResult<void>[]>;
}

export interface NetworkFixture {
  router: IPv4Host;
  /** An address outside the LAN where guests find servers on the host's loopback. */
  server: string;
  /** Every outbound TCP session the guests have opened, in order. */
  outbound: OutboundSession[];
  /**
   * Target ports whose TCP handler keeps running after both pipes settle,
   * until the session's signal aborts, like a host socket still flushing.
   */
  lingering: Set<number>;
  spawn(): Promise<TestGuest & { readonly address: string }>;
}

const SERVER = "198.51.100.1";

export function network_test_case(
  name: string,
  fn: (t: TestContext, fixture: NetworkFixture) => Promise<void>,
  wrap: (lan: EthernetNetwork) => EthernetNetwork = (lan) => lan,
) {
  guest_test(name, async (t, fixture) => {
    using lan = wrap(ethernetNetwork());
    using router = ipv4Host(lan, "192.0.2.1/24");
    using dhcp = dhcpServer(router, { gateway: router.address });
    const outbound: OutboundSession[] = [];
    const lingering = new Set<number>();
    using proxy = router.forwardTcp(async (session) => {
      const pipes = Promise.withResolvers<PromiseSettledResult<void>[]>();
      outbound.push({ target: session.target, signal: session.signal, pipes: pipes.promise });
      // A plain Duplex.toWeb adapter that records how each pipe settled.
      // nodeTcpProxy() from lowland/node has tests of its own.
      const socket = createConnection({
        host: session.target.hostname === SERVER ? "127.0.0.1" : session.target.hostname,
        port: session.target.port,
        signal: session.signal,
        allowHalfOpen: true,
      });
      void pipes.promise.catch(() => {});
      await once(socket, "connect").catch((error) => {
        pipes.reject(error);
        throw error;
      });
      const streams = Duplex.toWeb(socket);
      const piped = [
        session.readable.pipeTo(streams.writable as WritableStream<Uint8Array>),
        (streams.readable as ReadableStream<Uint8Array>).pipeTo(session.writable),
      ];
      pipes.resolve(Promise.allSettled(piped));
      await Promise.all(piped);
      if (lingering.has(session.target.port) && !session.signal.aborted)
        await once(session.signal, "abort");
    });
    await fn(t, {
      router,
      server: SERVER,
      outbound,
      lingering,
      async spawn() {
        const nic = networkDevice(lan, { dhcp: true });
        const guest = await fixture.spawn([nic]);
        const address = await dhcp.addressOf(nic, { signal: AbortSignal.timeout(5000) });
        await guest.fs.writeFile("/tmp/network-test", network_test);
        await guest.fs.chmod("/tmp/network-test", 0o755);
        return Object.assign(guest, { address });
      },
    });
  });
}
