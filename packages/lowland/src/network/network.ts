import {
  ethernetDevice,
  ethernetNetwork,
  type EthernetDevice,
  type EthernetNetwork,
  type MacAddress,
} from "../devices/net.ts";
import {
  machinePlugin,
  type MachinePlugin,
  type MachinePluginProvider,
} from "../machine/plugin.ts";
import { dispose } from "../disposal.ts";
import type { GuestAgent } from "../guest/agent.ts";
import { type DnsResolver, dns_server } from "./dns.ts";
import { ipv4_number } from "./ip.ts";
import { ipv4_host } from "./ipv4.ts";
import type { TcpConnection, TcpConnectOptions, TcpSession } from "./tcp.ts";
import type { UdpConnection, UdpConnectOptions } from "./udp.ts";

const GATEWAY_ADDRESS = "192.0.2.1";
const GATEWAY_MAC: MacAddress = [0x02, 0, 0, 0, 0, 1];

const networked_agents = new WeakSet<GuestAgent>();

/**
 * The outward-facing half of a `Network`: how to reach the world beyond the
 * virtual subnet on a guest's behalf.
 */
export interface NetworkOptions {
  /**
   * Handles one TCP session whenever a guest connects outside the virtual
   * subnet. The callback starts at SYN receipt and lives for the whole
   * connection. Its first stream read, write, or writable close starts the
   * handshake; merely acquiring a reader or writer does not. Throwing before
   * first I/O rejects the pending connection, while throwing afterwards resets
   * it.
   *
   * In Node, implement it with `net.connect`. A browser has no raw TCP, so
   * there it bridges to whatever transport you control — a WebSocket proxy,
   * say.
   */
  connectTcp: (session: TcpSession) => void | PromiseLike<void>;
  /** Looks up the names that guests ask for. */
  resolveDns: DnsResolver;
}

/**
 * A private IPv4 network, created by `createNetwork`. Agents attached to the
 * same network can reach each other, and the host can connect to any of them.
 */
export interface Network extends Disposable {
  /**
   * The gateway address, `192.0.2.1`. From inside a guest this is the host
   * endpoint: TCP connections to it reach the host's loopback through the
   * `connectTcp` adapter, except to port 53, which answers DNS.
   */
  readonly gateway: string;
  /**
   * Attaches a guest agent to this network. The returned plugin contributes
   * the NIC and the `ip=` kernel argument that configures it. An agent
   * supports one network attachment.
   */
  attach(agent: GuestAgent): NetworkAttachment;
  /**
   * Connects from the host to a port on an attached guest. Resolves once
   * the guest accepts the connection; rejects if nothing is listening there
   * or no guest has the address. If the guest may not be listening yet,
   * retry.
   *
   * @example Reach a server running in the guest
   * ```ts
   * const server = await guest.exec(["nc", "-l", "-p", "8080"]);
   * let connection;
   * for (;;) {
   *   try {
   *     connection = await attachment.connect({ port: 8080 });
   *     break;
   *   } catch {
   *     await new Promise((resolve) => setTimeout(resolve, 50));
   *   }
   * }
   * const writer = connection.writable.getWriter();
   * await writer.write(new TextEncoder().encode("hello from the host\n"));
   * await writer.close();
   * const reader = server.stdout.getReader();
   * console.log(new TextDecoder().decode((await reader.read()).value));
   * await server.kill();
   * ```
   */
  connect(options: TcpConnectOptions): Promise<TcpConnection>;
  connect(options: UdpConnectOptions): Promise<UdpConnection>;
  /** Closes every connection and detaches every guest. */
  close(): void;
}

/** A guest-specific network attachment and machine plugin. */
export interface NetworkAttachment extends MachinePluginProvider {
  /** The guest's address on the network, e.g. `"192.0.2.2"`. */
  readonly address: string;
  /** Connects to a port on this guest — `network.connect` with the address filled in. */
  connect(options: Omit<TcpConnectOptions, "hostname">): Promise<TcpConnection>;
  connect(options: Omit<UdpConnectOptions, "hostname">): Promise<UdpConnection>;
}

interface Attachment {
  readonly address: string;
  readonly device: EthernetDevice;
  close(): void;
}

const do_attach_guest = Symbol("attach guest to network");

interface InternalNetwork extends Network {
  [do_attach_guest](): Attachment;
}

/**
 * Creates a private IPv4 network: an Ethernet switch in this process plus a
 * userspace TCP/IP endpoint at `192.0.2.1`. Attach every guest agent that
 * should be on the network; guests on the same network reach each other over
 * real TCP and UDP.
 *
 * Guest traffic beyond the subnet goes through the adapters: outbound TCP
 * is proxied with `connectTcp`, DNS is answered with `resolveDns`, and UDP
 * is delivered to the gateway only. The network is disposable — closing it
 * (or ending an `await using` scope) tears down every connection.
 *
 * Guests on one network trust each other: a guest can take over another's
 * address, and then receives the connections meant for it. Give guests that
 * must be kept apart a network each.
 *
 * @example Give guests internet access from Node
 * ```ts
 * import { createConnection } from "node:net";
 * import { resolve4 } from "node:dns/promises";
 * import { once } from "node:events";
 * import { Duplex } from "node:stream";
 *
 * const network = createNetwork({
 *   async connectTcp(session) {
 *     // Each direction closes independently, so keep the socket half-open
 *     // after the remote's FIN until the guest finishes sending too. Needs
 *     // Node 24.20 or 26.7: before them, a half-open Duplex.toWeb readable
 *     // never ends at the remote's FIN.
 *     const socket = createConnection({ host: session.target.hostname,
 *       port: session.target.port, signal: session.signal, allowHalfOpen: true });
 *     await once(socket, "connect");
 *     const streams = Duplex.toWeb(socket);
 *     await Promise.all([
 *       session.readable.pipeTo(streams.writable as WritableStream<Uint8Array>),
 *       (streams.readable as ReadableStream<Uint8Array>).pipeTo(session.writable),
 *     ]);
 *   },
 *   async resolveDns(name) {
 *     try {
 *       const addresses = await resolve4(name);
 *       return addresses.map((data) => ({ type: "A", data }));
 *     } catch (error) {
 *       if (error.code === "ENOTFOUND") return undefined; // There is no such name.
 *       if (error.code === "ENODATA") return []; // It has no IPv4 address.
 *       throw error;
 *     }
 *   },
 * });
 *
 * const agent = guestAgent();
 * const attachment = network.attach(agent);
 * const machine = await bootMachine({
 *   cpus: 1,
 *   plugins: [agent, attachment],
 * });
 * // Guests can now reach whatever the host process can:
 * const guest = await agent.init(machine);
 * // Mount a root and enter it, then:
 * const process = await guest.exec(["wget", "-qO-", "http://example.com"]);
 * ```
 */
export function createNetwork(options: NetworkOptions): Network {
  return network_on(ethernetNetwork(), options);
}

/** `createNetwork()` on a given switch, so that a test can use one that loses frames. */
export function network_on(
  ethernet: EthernetNetwork,
  { connectTcp, resolveDns }: NetworkOptions,
): Network {
  /** Aborts when the guest at an address is detached. */
  const guests = new Map<string, AbortController>();
  /** The same by MAC address, which tells whose port a frame came from. */
  const ports = new Map<string, AbortSignal>();
  const host = ipv4_host(
    {
      addPort: (receive) =>
        ethernet.addPort((frame) => {
          const port = ports.get(frame.subarray(6, 12).join());
          if (port) receive(frame, port);
        }),
    },
    {
      ip: ipv4_number(GATEWAY_ADDRESS),
      mac_address: GATEWAY_MAC,
      connectTcp(session) {
        const { hostname, port } = session.target;
        if (hostname !== GATEWAY_ADDRESS) return connectTcp(session);
        return connectTcp({ ...session, target: { hostname: "127.0.0.1", port } });
      },
    },
  );
  dns_server(host, resolveDns);
  let next_address = 2;
  let closed = false;

  const network: InternalNetwork = {
    gateway: GATEWAY_ADDRESS,
    attach(agent) {
      return attach_guest(network, agent);
    },
    connect(options: TcpConnectOptions | UdpConnectOptions) {
      if (closed) return Promise.reject(new Error("network is closed"));
      const guest = guests.get(options.hostname);
      if (!guest) {
        return Promise.reject(new Error(`${options.hostname} is not attached to this network`));
      }
      if (options.transport === "udp") return host.connect_udp(options, guest.signal);
      const signals = options.signal ? [options.signal, guest.signal] : [guest.signal];
      return host.connect_tcp(options, AbortSignal.any(signals));
    },
    [do_attach_guest]() {
      if (closed) throw new Error("network is closed");
      if (next_address > 254) throw new Error("network has no guest addresses left");
      const suffix = next_address++;
      const address = `192.0.2.${suffix}`;
      const mac_address: MacAddress = [0x02, 0, 0, 0, 0, suffix];
      const device = ethernetDevice(ethernet, { macAddress: mac_address });
      const guest = new AbortController();
      guests.set(address, guest);
      ports.set(mac_address.join(), guest.signal);
      return {
        address,
        device,
        close() {
          guests.delete(address);
          ports.delete(mac_address.join());
          guest.abort(new Error("guest detached from network"));
        },
      };
    },
    close() {
      if (closed) return;
      closed = true;
      for (const guest of guests.values()) guest.abort(new Error("network closed"));
      guests.clear();
      ports.clear();
      ethernet.close();
    },
    [dispose]() {
      network.close();
    },
  };
  return network;
}

function attach_guest(network: Network, agent: GuestAgent): NetworkAttachment {
  if (networked_agents.has(agent)) throw new Error("guest agent already has a network attachment");
  const attachment = (network as InternalNetwork)[do_attach_guest]();
  networked_agents.add(agent);
  let configured = false;
  const plugin: MachinePlugin = {
    configure(setup) {
      if (configured) throw new Error("guest network is already attached to a machine");
      configured = true;
      setup.devices.add(attachment.device);
      setup.args.add(`ip=${attachment.address}::${network.gateway}:255.255.255.0::eth0:off`);
    },
  };
  void attachment.device.virtio.closed.finally(() => attachment.close()).catch(() => {});

  function connect(options: Omit<TcpConnectOptions, "hostname">): Promise<TcpConnection>;
  function connect(options: Omit<UdpConnectOptions, "hostname">): Promise<UdpConnection>;
  function connect(
    options: Omit<TcpConnectOptions, "hostname"> | Omit<UdpConnectOptions, "hostname">,
  ) {
    if (options.transport === "udp") {
      return network.connect({ ...options, hostname: attachment.address });
    }
    return network.connect({ ...options, hostname: attachment.address });
  }

  const guest_network: NetworkAttachment = {
    address: attachment.address,
    connect,
    [machinePlugin]() {
      return plugin;
    },
  };
  return guest_network;
}
