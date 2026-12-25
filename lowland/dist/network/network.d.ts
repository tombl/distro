import { type MachinePluginProvider } from "../machine/plugin.ts";
import { type GuestAgent } from "../guest/agent.ts";
/** One end of a connection: transport, host, and port. */
export interface NetworkAddress {
    readonly transport: "tcp" | "udp";
    readonly hostname: string;
    readonly port: number;
}
/**
 * A TCP connection between the host and a guest. Data moves as web streams:
 * write to `writable`, read from `readable`.
 */
export interface TcpConnection {
    /** Bytes from the guest. */
    readonly readable: ReadableStream<Uint8Array>;
    /** Bytes to the guest. */
    readonly writable: WritableStream<Uint8Array>;
    /** The host side of the connection. */
    readonly localAddr: NetworkAddress;
    /** The guest side of the connection. */
    readonly remoteAddr: NetworkAddress;
    /** Resets and closes the connection. */
    close(): void;
}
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
export interface TcpConnectOptions {
    /** The guest's address on the network, e.g. `attachment.address`. */
    hostname: string;
    port: number;
    transport?: "tcp";
    /** Aborts the pending connection and any connection it establishes. */
    signal?: AbortSignal;
}
export interface UdpConnectOptions {
    /** The guest's address on the network, e.g. `attachment.address`. */
    hostname: string;
    port: number;
    transport: "udp";
}
/** One lazily established, supervised outbound guest TCP session. */
export interface TcpSession {
    /**
     * The destination the guest connected to. `hostname` is always an IPv4
     * address, never a name: guests resolve names through `resolveDns` before
     * connecting. Connections to the gateway arrive as `127.0.0.1`.
     */
    readonly target: {
        readonly hostname: string;
        readonly port: number;
    };
    /**
     * Bytes received from the guest. The first read starts the TCP handshake.
     * Ends when the guest half-closes its side (FIN), and errors when the flow
     * is reset.
     */
    readonly readable: ReadableStream<Uint8Array>;
    /**
     * Bytes sent to the guest. The first write or close starts the TCP
     * handshake. Closing it sends FIN once all written data is acknowledged.
     * Errors when the flow is reset.
     */
    readonly writable: WritableStream<Uint8Array>;
    /**
     * Aborted when the flow is reset: by a guest RST, by aborting or cancelling
     * the session's streams, or by `connectTcp` throwing. A connection that ends
     * with a FIN in each direction does not abort it. Closing the network or
     * detaching the guest aborts it while `connectTcp` is still running, even
     * after a graceful close, so host resources still flushing are released.
     */
    readonly signal: AbortSignal;
}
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
    /** Answers guest DNS A queries with the IPv4 addresses for `hostname`. */
    resolveDns: (hostname: string) => Promise<string[]>;
}
/**
 * A private IPv4 network, created by `createNetwork`. Agents attached to the
 * same network can reach each other, and the host can connect to any of them.
 */
export interface Network extends Disposable {
    /**
     * The gateway address, `192.0.2.1`. From inside a guest this is the host
     * endpoint: TCP connections to it reach the host's loopback through the
     * `connectTcp` adapter.
     */
    readonly gateway: string;
    /**
     * Attaches a guest agent to this network. The returned plugin contributes
     * the NIC and configures it after the guest agent becomes ready. An agent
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
     * const server = await agent.exec(["nc", "-l", "-p", "8080"]);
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
 *   resolveDns: resolve4,
 * });
 *
 * const agent = guestAgent();
 * const attachment = network.attach(agent);
 * const machine = await bootMachine({
 *   cpus: 1,
 *   plugins: [agent, root, attachment],
 * });
 * // Guests can now reach whatever the host process can:
 * const process = await agent.exec(["wget", "-qO-", "http://example.com"]);
 * ```
 */
export declare function createNetwork({ connectTcp, resolveDns }: NetworkOptions): Network;
