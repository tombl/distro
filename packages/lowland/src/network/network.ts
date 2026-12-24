import {
  ethernetDevice,
  ethernetNetwork,
  type EthernetNetwork,
  type EthernetPort,
  type MacAddress,
} from "../devices/net.ts";
import {
  machinePlugin,
  type MachinePlugin,
  type MachinePluginProvider,
} from "../machine/plugin.ts";
import { dispose } from "../disposal.ts";
import { Bytes, FixedArray, Struct, U16BE, U32BE, U8 } from "../bytes/index.ts";
import { wait_for_agent, type GuestAgent } from "../guest/agent.ts";
import {
  checksum,
  GATEWAY_ADDRESS,
  GATEWAY_IP,
  IpProtocol,
  ipv4_number,
  valid_port,
  type Attachment,
  type NetworkAddress,
  type ParsedIpPacket,
} from "./ip.ts";
import {
  tcp_endpoint,
  type TcpConnection,
  type TcpConnectOptions,
  type TcpSession,
} from "./tcp.ts";

const GATEWAY_MAC: MacAddress = [0x02, 0, 0, 0, 0, 1];
/** Host-facing UDP streams retain at most this many datagrams, then tail-drop. */
const UDP_READABLE_QUEUE_CAP = 64;
const ETHERNET_MTU = 1500;
const IP_REASSEMBLY_TIMEOUT_MS = 60_000;
const MAX_IP_REASSEMBLIES = 64;
const MAX_IP_FRAGMENTS = 64;
const networked_agents = new WeakSet<GuestAgent>();

const EthernetType = { IPv4: 0x0800, ARP: 0x0806 } as const;

const Mac = FixedArray(U8, 6);

class EthernetHeader extends Struct({
  destination: Mac,
  source: Mac,
  type: U16BE,
}) {}

class ArpPacket extends Struct({
  hardware_type: U16BE,
  protocol_type: U16BE,
  hardware_length: U8,
  protocol_length: U8,
  operation: U16BE,
  sender_mac: Mac,
  sender_ip: U32BE,
  target_mac: Mac,
  target_ip: U32BE,
}) {}

class Ipv4Header extends Struct({
  version_and_header_length: U8,
  type_of_service: U8,
  total_length: U16BE,
  identification: U16BE,
  flags_and_fragment_offset: U16BE,
  time_to_live: U8,
  protocol: U8,
  header_checksum: U16BE,
  source: U32BE,
  destination: U32BE,
}) {}

const MAX_IP_PAYLOAD = 0xffff - Ipv4Header.size;
const IP_FRAGMENT_PAYLOAD = Math.floor((ETHERNET_MTU - Ipv4Header.size) / 8) * 8;

class UdpHeader extends Struct({
  source_port: U16BE,
  destination_port: U16BE,
  length: U16BE,
  header_checksum: U16BE,
}) {}

class DnsHeader extends Struct({
  id: U16BE,
  flags: U16BE,
  question_count: U16BE,
  answer_count: U16BE,
  authority_count: U16BE,
  additional_count: U16BE,
}) {}

class DnsQuestionFooter extends Struct({ type: U16BE, klass: U16BE }) {}

class DnsIpv4Answer extends Struct({
  name: U16BE,
  type: U16BE,
  klass: U16BE,
  ttl: U32BE,
  length: U16BE,
  address: U32BE,
}) {}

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

export interface UdpConnectOptions {
  /** The guest's address on the network, e.g. `attachment.address`. */
  hostname: string;
  port: number;
  transport: "udp";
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

async function configure_guest_network(agent: GuestAgent, address: string, gateway: string) {
  const deadline = performance.now() + 10_000;
  let failure: unknown;
  while (performance.now() < deadline) {
    try {
      await agent.fs.stat("/sys/class/net/eth0");
      failure = undefined;
      break;
    } catch (error) {
      failure = error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  if (failure) throw new Error("guest network device did not appear", { cause: failure });

  const result = await agent.run([
    "/bin/sh",
    "-c",
    [
      "/sbin/ifconfig lo up",
      `/sbin/ifconfig eth0 ${address} netmask 255.255.255.0 up`,
      `/sbin/route add default gw ${gateway} eth0`,
    ].join(" && "),
  ]);
  if (!result.status.success) {
    const decoder = new TextDecoder();
    const output = `${decoder.decode(result.stdout)}${decoder.decode(result.stderr)}`.trim();
    throw new Error(
      `guest network configuration failed (${result.status.code})${output ? `: ${output}` : ""}`,
    );
  }
}

const do_attach_guest = Symbol("attach guest to network");

interface InternalNetwork extends Network {
  [do_attach_guest](): Attachment;
}

interface ParsedIpFragment extends ParsedIpPacket {
  identification: number;
  header_length: number;
  offset: number;
  more_fragments: boolean;
}

interface IpFragment {
  offset: number;
  payload: Uint8Array;
}

interface IpReassembly {
  readonly source: number;
  readonly destination: number;
  readonly protocol: number;
  readonly fragments: IpFragment[];
  readonly timeout: ReturnType<typeof setTimeout>;
  total_length?: number;
}

interface ParsedUdpDatagram {
  source_port: number;
  destination_port: number;
  payload: Uint8Array;
}

interface UdpFlow {
  readonly key: string;
  readonly guest: Attachment;
  readonly guest_port: number;
  readonly host_port: number;
  readonly readable: ReadableStream<Uint8Array>;
  controller: ReadableStreamDefaultController<Uint8Array>;
  closed: boolean;
}

function udp_key(guest_ip: number, guest_port: number, host_port: number) {
  return `${guest_ip}:${guest_port}:${host_port}`;
}

function parse_ip(frame: Uint8Array): ParsedIpFragment | undefined {
  if (frame.byteLength < EthernetHeader.size + Ipv4Header.size) return;
  if (new EthernetHeader(frame).type !== EthernetType.IPv4) return;
  const bytes = frame.subarray(EthernetHeader.size);
  const header = new Ipv4Header(bytes);
  const header_length = (header.version_and_header_length & 0x0f) * 4;
  if (
    header.version_and_header_length >>> 4 !== 4 ||
    header_length < Ipv4Header.size ||
    header_length > bytes.byteLength
  )
    return;
  if (header.total_length < header_length || header.total_length > bytes.byteLength) return;
  const payload = bytes.subarray(header_length, header.total_length);
  const offset = (header.flags_and_fragment_offset & 0x1fff) * 8;
  const more_fragments = (header.flags_and_fragment_offset & 0x2000) !== 0;
  if ((offset !== 0 || more_fragments) && payload.byteLength === 0) return;
  if (more_fragments && payload.byteLength % 8 !== 0) return;
  if (offset + payload.byteLength > MAX_IP_PAYLOAD) return;
  return {
    source: header.source,
    destination: header.destination,
    protocol: header.protocol,
    payload,
    identification: header.identification,
    header_length,
    offset,
    more_fragments,
  };
}

function parse_udp(payload: Uint8Array): ParsedUdpDatagram | undefined {
  if (payload.byteLength < UdpHeader.size) return;
  const header = new UdpHeader(payload);
  if (header.length < UdpHeader.size || header.length > payload.byteLength) return;
  return {
    source_port: header.source_port,
    destination_port: header.destination_port,
    payload: payload.subarray(UdpHeader.size, header.length),
  };
}

function decode_dns_name(packet: Uint8Array, offset: number) {
  const labels: string[] = [];
  for (;;) {
    const length = packet[offset++];
    if (length === undefined) throw new Error("truncated DNS name");
    if (length === 0) break;
    if ((length & 0xc0) !== 0 || offset + length > packet.byteLength) {
      throw new Error("unsupported DNS name");
    }
    labels.push(new TextDecoder().decode(packet.subarray(offset, offset + length)));
    offset += length;
  }
  return { hostname: labels.join("."), end: offset };
}

function dns_response(query: Uint8Array, addresses: readonly string[]) {
  if (query.byteLength < DnsHeader.size) throw new Error("short DNS query");
  const input = new DnsHeader(query);
  if (input.question_count !== 1) throw new Error("DNS query must have one question");
  const name = decode_dns_name(query, DnsHeader.size);
  if (name.end + DnsQuestionFooter.size > query.byteLength) {
    throw new Error("truncated DNS question");
  }
  const question_end = name.end + DnsQuestionFooter.size;
  const question = new DnsQuestionFooter(query.subarray(name.end));
  const answer_addresses = question.type === 1 && question.klass === 1 ? addresses : [];
  const result = new Bytes(question_end + answer_addresses.length * DnsIpv4Answer.size);
  const header = result.alloc(DnsHeader);
  result.append(query.subarray(DnsHeader.size, question_end));
  header.value = {
    id: input.id,
    flags: 0x8180,
    question_count: 1,
    answer_count: answer_addresses.length,
    authority_count: 0,
    additional_count: 0,
  };
  for (const address of answer_addresses) {
    result.alloc(DnsIpv4Answer).value = {
      name: 0xc00c,
      type: 1,
      klass: 1,
      ttl: 60,
      length: 4,
      address: ipv4_number(address),
    };
  }
  return result.array;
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
export function createNetwork(options: NetworkOptions): Network {
  return network_on(ethernetNetwork(), options);
}

/** `createNetwork()` on a given switch, so that a test can use one that loses frames. */
export function network_on(
  ethernet: EthernetNetwork,
  { connectTcp, resolveDns }: NetworkOptions,
): Network {
  const attachments = new Map<number, Attachment>();
  const { receive_tcp, connect_tcp, abort_tcp_flows } = tcp_endpoint({
    attachments,
    allocate_port,
    send_ip,
    connectTcp,
  });
  const udp_flows = new Map<string, UdpFlow>();
  const ip_reassemblies = new Map<string, IpReassembly>();
  let next_address = 2;
  let next_port = 49152;
  let ip_identifier = 0;
  let closed = false;

  function allocate_port(in_use: (port: number) => boolean) {
    for (let attempts = 0; attempts < 65535 - 49152; attempts++) {
      const port = next_port;
      next_port = port === 65535 ? 49152 : port + 1;
      if (!in_use(port)) return port;
    }
    throw new Error("no network ports available");
  }

  function ip_packet(
    destination_mac: MacAddress,
    source_ip: number,
    destination_ip: number,
    protocol: number,
    payload: Uint8Array,
    identification: number,
    flags_and_fragment_offset: number,
  ) {
    const frame = new Bytes(EthernetHeader.size + Ipv4Header.size + payload.byteLength);
    frame.alloc(EthernetHeader).value = {
      destination: [...destination_mac],
      source: [...GATEWAY_MAC],
      type: EthernetType.IPv4,
    };
    const allocated = frame.alloc(Ipv4Header);
    allocated.value = {
      version_and_header_length: 0x45,
      type_of_service: 0,
      total_length: Ipv4Header.size + payload.byteLength,
      identification,
      flags_and_fragment_offset,
      time_to_live: 64,
      protocol,
      header_checksum: 0,
      source: source_ip,
      destination: destination_ip,
    };
    allocated.value.header_checksum = checksum(
      frame.array.subarray(EthernetHeader.size, EthernetHeader.size + Ipv4Header.size),
    );
    frame.append(payload);
    return frame.array;
  }

  async function send_ip(
    destination_mac: MacAddress,
    source_ip: number,
    destination_ip: number,
    protocol: number,
    payload: Uint8Array,
  ) {
    if (payload.byteLength > MAX_IP_PAYLOAD) throw new RangeError("IPv4 payload is too large");
    const identification = ip_identifier++ & 0xffff;
    if (payload.byteLength <= IP_FRAGMENT_PAYLOAD) {
      await gateway.send(
        ip_packet(
          destination_mac,
          source_ip,
          destination_ip,
          protocol,
          payload,
          identification,
          0x4000,
        ),
      );
      return;
    }
    for (let offset = 0; offset < payload.byteLength; offset += IP_FRAGMENT_PAYLOAD) {
      const end = Math.min(offset + IP_FRAGMENT_PAYLOAD, payload.byteLength);
      await gateway.send(
        ip_packet(
          destination_mac,
          source_ip,
          destination_ip,
          protocol,
          payload.subarray(offset, end),
          identification,
          (end < payload.byteLength ? 0x2000 : 0) | (offset / 8),
        ),
      );
    }
  }

  function udp_datagram(source_port: number, destination_port: number, payload: Uint8Array) {
    const datagram = new Bytes(UdpHeader.size + payload.byteLength);
    datagram.alloc(UdpHeader).value = {
      source_port,
      destination_port,
      length: UdpHeader.size + payload.byteLength,
      header_checksum: 0,
    };
    datagram.append(payload);
    return datagram.array;
  }

  async function receive_dns(guest: Attachment, datagram: ParsedUdpDatagram) {
    try {
      const { hostname } = decode_dns_name(datagram.payload, 12);
      const response = dns_response(datagram.payload, await resolveDns(hostname));
      const udp = udp_datagram(53, datagram.source_port, response);
      await send_ip(guest.mac_address, GATEWAY_IP, guest.ip, IpProtocol.UDP, udp);
    } catch {
      // A malformed or failed DNS query behaves like an unreachable resolver.
    }
  }

  function receive_udp(ip: ParsedIpPacket) {
    const datagram = parse_udp(ip.payload);
    if (!datagram) return;
    const guest = attachments.get(ip.source);
    if (!guest) return;
    if (ip.destination === GATEWAY_IP && datagram.destination_port === 53) {
      void receive_dns(guest, datagram);
      return;
    }
    if (ip.destination !== GATEWAY_IP) return;
    const flow = udp_flows.get(udp_key(ip.source, datagram.source_port, datagram.destination_port));
    if (flow && (flow.controller.desiredSize ?? 0) > 0) {
      flow.controller.enqueue(datagram.payload.slice());
    }
  }

  function receive_arp(frame: Uint8Array) {
    if (frame.byteLength < EthernetHeader.size + ArpPacket.size) return;
    const ethernet_header = new EthernetHeader(frame);
    const request = new ArpPacket(frame.subarray(EthernetHeader.size));
    if (
      ethernet_header.type !== EthernetType.ARP ||
      request.hardware_type !== 1 ||
      request.protocol_type !== EthernetType.IPv4 ||
      request.hardware_length !== Mac.size ||
      request.protocol_length !== 4 ||
      request.operation !== 1 ||
      request.target_ip !== GATEWAY_IP
    )
      return;
    const reply = new Bytes(EthernetHeader.size + ArpPacket.size);
    reply.alloc(EthernetHeader).value = {
      destination: request.sender_mac,
      source: [...GATEWAY_MAC],
      type: EthernetType.ARP,
    };
    reply.alloc(ArpPacket).value = {
      hardware_type: 1,
      protocol_type: EthernetType.IPv4,
      hardware_length: Mac.size,
      protocol_length: 4,
      operation: 2,
      sender_mac: [...GATEWAY_MAC],
      sender_ip: GATEWAY_IP,
      target_mac: request.sender_mac,
      target_ip: request.sender_ip,
    };
    void gateway.send(reply.array);
  }

  function ip_reassembly_key(fragment: ParsedIpFragment) {
    return `${fragment.source}:${fragment.destination}:${fragment.protocol}:${fragment.identification}`;
  }

  function discard_ip_reassembly(key: string) {
    const reassembly = ip_reassemblies.get(key);
    if (!reassembly) return;
    clearTimeout(reassembly.timeout);
    ip_reassemblies.delete(key);
  }

  function reassemble_ip(fragment: ParsedIpFragment): ParsedIpPacket | undefined {
    const key = ip_reassembly_key(fragment);
    if (fragment.offset === 0 && !fragment.more_fragments) {
      discard_ip_reassembly(key);
      return fragment;
    }
    let reassembly = ip_reassemblies.get(key);
    if (!reassembly) {
      if (ip_reassemblies.size === MAX_IP_REASSEMBLIES) {
        discard_ip_reassembly(ip_reassemblies.keys().next().value!);
      }
      reassembly = {
        source: fragment.source,
        destination: fragment.destination,
        protocol: fragment.protocol,
        fragments: [],
        timeout: setTimeout(() => discard_ip_reassembly(key), IP_REASSEMBLY_TIMEOUT_MS),
      };
      ip_reassemblies.set(key, reassembly);
    }

    const end = fragment.offset + fragment.payload.byteLength;
    if (
      (fragment.offset === 0 && end + fragment.header_length > 0xffff) ||
      (reassembly.total_length !== undefined && end > reassembly.total_length)
    ) {
      discard_ip_reassembly(key);
      return;
    }
    const insertion = reassembly.fragments.findIndex(
      (candidate) => fragment.offset < candidate.offset + candidate.payload.byteLength,
    );
    const next = insertion === -1 ? undefined : reassembly.fragments[insertion];
    const previous =
      insertion === -1
        ? reassembly.fragments.at(-1)
        : insertion === 0
          ? undefined
          : reassembly.fragments[insertion - 1];
    if (
      (previous && fragment.offset < previous.offset + previous.payload.byteLength) ||
      (next && end > next.offset)
    ) {
      const duplicate = reassembly.fragments.find(
        (candidate) =>
          candidate.offset === fragment.offset &&
          candidate.payload.byteLength === fragment.payload.byteLength,
      );
      if (duplicate && duplicate.payload.every((byte, index) => byte === fragment.payload[index])) {
        return;
      }
      discard_ip_reassembly(key);
      return;
    }
    if (reassembly.fragments.length === MAX_IP_FRAGMENTS) {
      discard_ip_reassembly(key);
      return;
    }
    reassembly.fragments.splice(insertion === -1 ? reassembly.fragments.length : insertion, 0, {
      offset: fragment.offset,
      payload: fragment.payload.slice(),
    });

    if (!fragment.more_fragments) {
      if (reassembly.total_length !== undefined && reassembly.total_length !== end) {
        discard_ip_reassembly(key);
        return;
      }
      if (reassembly.fragments.some((candidate) => candidate.offset >= end)) {
        discard_ip_reassembly(key);
        return;
      }
      reassembly.total_length = end;
    }
    if (reassembly.total_length === undefined || reassembly.fragments[0]?.offset !== 0) return;
    let length = 0;
    for (const candidate of reassembly.fragments) {
      if (candidate.offset !== length) return;
      length += candidate.payload.byteLength;
    }
    if (length !== reassembly.total_length) return;

    const payload = new Uint8Array(length);
    for (const candidate of reassembly.fragments) payload.set(candidate.payload, candidate.offset);
    discard_ip_reassembly(key);
    return {
      source: reassembly.source,
      destination: reassembly.destination,
      protocol: reassembly.protocol,
      payload,
    };
  }

  function receive_frame(frame: Uint8Array) {
    receive_arp(frame);
    // A switch also passes on frames for guests that it does not know.
    const { destination } = new EthernetHeader(frame);
    if (destination.some((byte, index) => byte !== GATEWAY_MAC[index])) return;
    const fragment = parse_ip(frame);
    if (!fragment) return;
    const ip = reassemble_ip(fragment);
    if (!ip) return;
    const source_mac = new EthernetHeader(frame).source as unknown as MacAddress;
    if (ip.protocol === IpProtocol.TCP) receive_tcp(ip, source_mac);
    else if (ip.protocol === IpProtocol.UDP) receive_udp(ip);
  }

  const gateway: EthernetPort = ethernet.addPort(receive_frame);

  function connect_udp(options: UdpConnectOptions): Promise<UdpConnection> {
    if (!valid_port(options.port)) return Promise.reject(new TypeError("invalid UDP port"));
    let address: number;
    try {
      address = ipv4_number(options.hostname);
    } catch (error) {
      return Promise.reject(error);
    }
    const guest = attachments.get(address);
    if (!guest)
      return Promise.reject(new Error(`${options.hostname} is not attached to this network`));
    const host_port = allocate_port((candidate) =>
      udp_flows.has(udp_key(guest.ip, options.port, candidate)),
    );
    const key = udp_key(guest.ip, options.port, host_port);
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const readable = new ReadableStream<Uint8Array>(
      {
        start(value) {
          controller = value;
        },
        cancel() {
          close();
        },
      },
      {
        highWaterMark: UDP_READABLE_QUEUE_CAP,
        size() {
          return 1;
        },
      },
    );
    const flow: UdpFlow = {
      key,
      guest,
      guest_port: options.port,
      host_port,
      readable,
      controller,
      closed: false,
    };
    udp_flows.set(key, flow);
    const close = () => {
      if (flow.closed) return;
      flow.closed = true;
      udp_flows.delete(key);
      try {
        controller.close();
      } catch {
        // The stream was already cancelled.
      }
    };
    const writable = new WritableStream<Uint8Array>({
      async write(payload) {
        if (flow.closed) throw new Error("UDP connection is closed");
        const datagram = udp_datagram(host_port, options.port, payload);
        await send_ip(guest.mac_address, GATEWAY_IP, guest.ip, IpProtocol.UDP, datagram);
      },
      close,
      abort: close,
    });
    return Promise.resolve({
      readable,
      writable,
      localAddr: { transport: "udp", hostname: GATEWAY_ADDRESS, port: host_port },
      remoteAddr: { transport: "udp", hostname: guest.address, port: options.port },
      close,
    });
  }

  const network: InternalNetwork = {
    gateway: GATEWAY_ADDRESS,
    attach(agent) {
      return attach_guest(network, agent);
    },
    connect(options: TcpConnectOptions | UdpConnectOptions) {
      if (closed) return Promise.reject(new Error("network is closed"));
      return options.transport === "udp" ? connect_udp(options) : connect_tcp(options);
    },
    [do_attach_guest]() {
      if (closed) throw new Error("network is closed");
      if (next_address > 254) throw new Error("network has no guest addresses left");
      const suffix = next_address++;
      const address = `192.0.2.${suffix}`;
      const ip = ipv4_number(address);
      const mac_address: MacAddress = [0x02, 0, 0, 0, 0, suffix];
      const device = ethernetDevice(ethernet, { macAddress: mac_address });
      let attached = true;
      const attachment: Attachment = {
        address,
        ip,
        mac_address,
        device,
        close() {
          if (!attached) return;
          attached = false;
          attachments.delete(ip);
          abort_tcp_flows(new Error("guest detached from network"), attachment);
          for (const flow of udp_flows.values()) {
            if (flow.guest === attachment) {
              flow.closed = true;
              udp_flows.delete(flow.key);
              flow.controller.close();
            }
          }
          for (const [key, reassembly] of ip_reassemblies) {
            if (reassembly.source === ip) discard_ip_reassembly(key);
          }
        },
      };
      attachments.set(ip, attachment);
      return attachment;
    },
    close() {
      if (closed) return;
      closed = true;
      abort_tcp_flows(new Error("network closed"));
      for (const flow of udp_flows.values()) {
        flow.closed = true;
        flow.controller.close();
      }
      udp_flows.clear();
      for (const key of ip_reassemblies.keys()) discard_ip_reassembly(key);
      attachments.clear();
      gateway.close();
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
    },
    async booted(machine) {
      await wait_for_agent(agent, machine);
      await configure_guest_network(agent, attachment.address, network.gateway);
    },
  };
  void attachment.device.closed.finally(() => attachment.close()).catch(() => {});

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
