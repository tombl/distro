import re
N="packages/lowland/src/network/"
def rd(f): return open(N+f).read()
def wr(f,s): open(N+f,"w").write(s)
def sub(s,*prs):
    for a,b in prs:
        assert s.count(a)==1,(s.count(a),a)
        s=s.replace(a,b)
    return s

# ip.ts
s=rd("ip.ts")
a=s.index("export interface Attachment {"); b=s.index("export function ipv4_number")
s=s[:a]+'''/** A sender on the network, as the switch and its frames describe it. */
export interface LinkPeer {
  readonly mac: MacAddress;
  /** Tells one switch port from another, and aborts when the port closes. */
  readonly port: AbortSignal;
}

'''+s[b:]
s=sub(s,('import type { EthernetDevice, MacAddress }','import type { MacAddress }'),
('''export const GATEWAY_ADDRESS = "192.0.2.1";
export const GATEWAY_IP = ipv4_number(GATEWAY_ADDRESS);

''',''),
('''  payload: Uint8Array;
}''','''  payload: Uint8Array;
  /** Who sent it. */
  peer: LinkPeer;
}'''))
wr("ip.ts",s)

# arp.ts
s=rd("arp.ts")
s=s[:s.index("/** What ARP needs")]+'''const ArpOperation = { REQUEST: 1, REPLY: 2 } as const;
const ARP_RETRY_MS = 1000;
/** Ask for 30 s, as long as TCP does: the guest may still be booting. */
const ARP_ATTEMPTS = 30;

const BROADCAST_MAC: MacAddress = [0xff, 0xff, 0xff, 0xff, 0xff, 0xff];

/** What ARP needs from the host that it runs on. */
interface ArpOptions {
  readonly ip: number;
  readonly mac_address: MacAddress;
  send(frame: Uint8Array): Promise<void>;
}

/** Tells others the Ethernet address of the host, and finds theirs. */
export function arp_endpoint({ ip, mac_address, send }: ArpOptions) {
  const peers = new Map<number, LinkPeer>();
  /** Each checks whether one `resolve()` has its answer. */
  const waiting = new Set<() => void>();

  function send_arp(operation: number, target_mac: MacAddress, target_ip: number) {
    const frame = new Bytes(EthernetHeader.size + ArpPacket.size);
    frame.alloc(EthernetHeader).value = {
      destination: [...target_mac],
      source: [...mac_address],
      type: EthernetType.ARP,
    };
    frame.alloc(ArpPacket).value = {
      hardware_type: 1,
      protocol_type: EthernetType.IPv4,
      hardware_length: Mac.size,
      protocol_length: 4,
      operation,
      sender_mac: [...mac_address],
      sender_ip: ip,
      target_mac: [...target_mac],
      target_ip,
    };
    void send(frame.array).catch(() => {});
  }

  function receive_arp(frame: Uint8Array, peer: LinkPeer) {
    if (frame.byteLength < EthernetHeader.size + ArpPacket.size) return;
    const packet = new ArpPacket(frame.subarray(EthernetHeader.size));
    if (
      packet.hardware_type !== 1 ||
      packet.protocol_type !== EthernetType.IPv4 ||
      packet.hardware_length !== Mac.size ||
      packet.protocol_length !== 4 ||
      packet.target_ip !== ip
    )
      return;
    peers.set(packet.sender_ip, peer);
    for (const wake of waiting) wake();
    if (packet.operation === ArpOperation.REQUEST) {
      send_arp(ArpOperation.REPLY, peer.mac, packet.sender_ip);
    }
  }

  /** Finds who has the address `target`, and asks until `signal` aborts if nobody says so. */
  async function resolve(target: number, signal: AbortSignal): Promise<LinkPeer> {
    for (let attempt = 0; attempt <= ARP_ATTEMPTS; attempt++) {
      signal.throwIfAborted();
      const peer = peers.get(target);
      if (peer) return peer;
      if (attempt === ARP_ATTEMPTS) break;
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          waiting.delete(wake);
          signal.removeEventListener("abort", finish);
          resolve();
        };
        const wake = () => {
          if (peers.has(target)) finish();
        };
        const timer = setTimeout(finish, ARP_RETRY_MS);
        waiting.add(wake);
        signal.addEventListener("abort", finish);
        send_arp(ArpOperation.REQUEST, BROADCAST_MAC, target);
      });
    }
    throw new Error(`${ipv4_string(target)} does not answer`);
  }

  function forget_peers(port: AbortSignal) {
    for (const [address, peer] of peers) {
      if (peer.port === port) peers.delete(address);
    }
  }

  return { receive_arp, resolve, forget_peers };
}
'''
s=sub(s,('import { GATEWAY_IP } from "./ip.ts";','import { ipv4_string, type LinkPeer } from "./ip.ts";'))
wr("arp.ts",s)

# icmp.ts
wr("icmp.ts",'''// SPDX-License-Identifier: MIT

import { Struct, U16BE, U8 } from "../bytes/index.ts";
import { checksum } from "./ip.ts";

class IcmpHeader extends Struct({
  type: U8,
  code: U8,
  header_checksum: U16BE,
}) {}

const IcmpType = { ECHO_REPLY: 0, ECHO_REQUEST: 8 } as const;

/** The answer to a ping. All other ICMP has none. */
export function echo_reply(request: Uint8Array) {
  if (request.byteLength < IcmpHeader.size) return;
  const { type, code } = new IcmpHeader(request);
  if (type !== IcmpType.ECHO_REQUEST || code !== 0) return;
  // Over a message that includes its own checksum, a valid one is zero.
  if (checksum(request) !== 0) return;
  // The rest of the message comes back as it is.
  const message = request.slice();
  const reply = new IcmpHeader(message);
  reply.type = IcmpType.ECHO_REPLY;
  reply.header_checksum = 0;
  reply.header_checksum = checksum(message);
  return message;
}
''')
s=rd("arp.ts")
s=sub(s,('''  /** Each checks whether one `resolve()` has its answer. */
  const waiting = new Set<() => void>();
''','''  /** Every `resolve()` that has no answer yet. */
  const waiting = new Set<{ readonly target: number; finish(): void }>();
'''),
('''    peers.set(packet.sender_ip, peer);
    for (const wake of waiting) wake();
    if (packet.operation === ArpOperation.REQUEST) {
      send_arp(ArpOperation.REPLY, peer.mac, packet.sender_ip);
    }
''','''    const { sender_ip } = packet;
    // Keep only addresses that the host uses: a guest can claim any number.
    const answered = [...waiting].filter(({ target }) => target === sender_ip);
    if (answered.length > 0 || peers.has(sender_ip)) peers.set(sender_ip, peer);
    for (const { finish } of answered) finish();
    if (packet.operation === ArpOperation.REQUEST) {
      send_arp(ArpOperation.REPLY, peer.mac, sender_ip);
    }
'''),
('''        const finish = () => {
          clearTimeout(timer);
          waiting.delete(wake);
          signal.removeEventListener("abort", finish);
          resolve();
        };
        const wake = () => {
          if (peers.has(target)) finish();
        };
        const timer = setTimeout(finish, ARP_RETRY_MS);
        waiting.add(wake);
''','''        const finish = () => {
          clearTimeout(timer);
          waiting.delete(request);
          signal.removeEventListener("abort", finish);
          resolve();
        };
        const request = { target, finish };
        const timer = setTimeout(finish, ARP_RETRY_MS);
        waiting.add(request);
'''),
('''  /** Finds who has the address `target`, and asks until `signal` aborts if nobody says so. */
''','''  /** Finds who has the address `target`. */
'''))
wr("arp.ts",s)

# udp.ts
s=rd("udp.ts")
s=sub(s,('''  GATEWAY_ADDRESS,
  GATEWAY_IP,
  IpProtocol,
  ipv4_number,
  valid_port,
  type Attachment,
''','''  IpProtocol,
  ipv4_number,
  ipv4_string,
  valid_port,
  type LinkPeer,
'''),
("export interface ParsedUdpDatagram","interface ParsedUdpDatagram"),
("export function udp_datagram","function udp_datagram"),
('''interface UdpFlow {
  readonly key: string;
  readonly guest: Attachment;
  readonly guest_port: number;
  readonly host_port: number;
  readonly readable: ReadableStream<Uint8Array>;
  controller: ReadableStreamDefaultController<Uint8Array>;
  closed: boolean;
}
''','''/** Takes each datagram to one port, and may answer it. */
export type UdpHandler = (
  payload: Uint8Array,
  reply: (payload: Uint8Array) => Promise<void>,
) => void;
'''))
a=s.index("/** What UDP needs")
s=s[:a]+'''/** What UDP needs from the host that it runs on. */
interface UdpOptions {
  readonly ip: number;
  allocate_port(in_use: (port: number) => boolean): number;
  resolve(target: number, signal: AbortSignal): Promise<LinkPeer>;
  send_ip(
    destination_mac: MacAddress,
    source_ip: number,
    destination_ip: number,
    protocol: number,
    payload: Uint8Array,
  ): Promise<void>;
}

/** The host's side of every UDP channel on one network. */
export function udp_endpoint({ ip, allocate_port, resolve, send_ip }: UdpOptions) {
  const udp_flows = new Map<string, ReadableStreamDefaultController<Uint8Array>>();
  const udp_handlers = new Map<number, UdpHandler>();

  function receive_udp({ source, destination, payload, peer }: ParsedIpPacket) {
    const datagram = parse_udp(payload);
    if (!datagram || destination !== ip) return;
    const { source_port, destination_port } = datagram;
    const handler = udp_handlers.get(destination_port);
    if (handler) {
      handler(datagram.payload, (answer) => {
        const reply = udp_datagram(destination_port, source_port, answer);
        return send_ip(peer.mac, ip, source, IpProtocol.UDP, reply);
      });
      return;
    }
    const flow = udp_flows.get(udp_key(source, source_port, destination_port));
    if (flow && (flow.desiredSize ?? 0) > 0) flow.enqueue(datagram.payload.slice());
  }

  /** Has `handler` take every datagram to the host's own `port`. */
  function bind_udp(port: number, handler: UdpHandler) {
    udp_handlers.set(port, handler);
  }

  /** The channel closes when `signal` aborts. */
  async function connect_udp(
    options: UdpConnectOptions,
    signal: AbortSignal,
  ): Promise<UdpConnection> {
    if (!valid_port(options.port)) throw new TypeError("invalid UDP port");
    const guest_ip = ipv4_number(options.hostname);
    const host_port = allocate_port((candidate) =>
      udp_flows.has(udp_key(guest_ip, options.port, candidate)),
    );
    const key = udp_key(guest_ip, options.port, host_port);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      udp_flows.delete(key);
      signal.removeEventListener("abort", close);
      try {
        controller.close();
      } catch {
        // The stream was already cancelled.
      }
    };
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const readable = new ReadableStream<Uint8Array>(
      {
        start(value) {
          controller = value;
        },
        cancel: close,
      },
      {
        highWaterMark: UDP_READABLE_QUEUE_CAP,
        size() {
          return 1;
        },
      },
    );
    udp_flows.set(key, controller);
    signal.addEventListener("abort", close);
    const writable = new WritableStream<Uint8Array>({
      async write(payload) {
        if (closed) throw new Error("UDP connection is closed");
        const datagram = udp_datagram(host_port, options.port, payload);
        const { mac } = await resolve(guest_ip, signal);
        await send_ip(mac, ip, guest_ip, IpProtocol.UDP, datagram);
      },
      close,
      abort: close,
    });
    return {
      readable,
      writable,
      localAddr: { transport: "udp", hostname: ipv4_string(ip), port: host_port },
      remoteAddr: { transport: "udp", hostname: options.hostname, port: options.port },
      close,
    };
  }

  return { receive_udp, bind_udp, connect_udp };
}
'''
wr("udp.ts",s)

# tcp.ts
s=rd("tcp.ts")
s=sub(s,('''  GATEWAY_ADDRESS,
  GATEWAY_IP,
''',''),("  type Attachment,\n","  type LinkPeer,\n"),
('''  readonly guest: Attachment;
  readonly guest_port''','''  /** Where the guest's segments come from. Others can't add to the flow. */
  readonly link: LinkPeer;
  readonly guest_ip: number;
  readonly guest_port'''),
('''/** What TCP needs from the network that it runs on. */
interface TcpOptions {
  readonly attachments: ReadonlyMap<number, Attachment>;
  allocate_port(in_use: (port: number) => boolean): number;
''','''/** What TCP needs from the host that it runs on. */
interface TcpOptions {
  readonly ip: number;
  allocate_port(in_use: (port: number) => boolean): number;
  resolve(target: number, signal: AbortSignal): Promise<LinkPeer>;
'''),
("{ attachments, allocate_port, send_ip, connectTcp }: TcpOptions","{ ip: host_ip, allocate_port, resolve, send_ip, connectTcp }: TcpOptions"),
('''      flow.peer_ip,
      flow.guest.ip,
      flow.peer_port,''','''      flow.peer_ip,
      flow.guest_ip,
      flow.peer_port,'''),
('''      flow.guest.mac_address,
      flow.peer_ip,
      flow.guest.ip,
''','''      flow.link.mac,
      flow.peer_ip,
      flow.guest_ip,
'''),
("${flow.guest.address}:${flow.guest_port} does","${ipv4_string(flow.guest_ip)}:${flow.guest_port} does"),
('''  // Resets the flows of `guest`, or of every guest, including sessions whose
  // flow closed gracefully but whose callback is still flushing.
  function abort_tcp_flows(error: Error, guest?: Attachment) {
    for (const flow of new Set([...tcp_flows.values(), ...tcp_sessions])) {
      if (guest && flow.guest !== guest) continue;
      abort''','''  // Resets the flows from `port`, including sessions whose flow closed
  // gracefully but whose callback is still flushing.
  function abort_tcp_flows(port: AbortSignal) {
    const error = port.reason;
    for (const flow of new Set([...tcp_flows.values(), ...tcp_sessions])) {
      if (flow.link.port !== port) continue;
      abort'''),
("hostname: GATEWAY_ADDRESS, port","hostname: ipv4_string(host_ip), port"),
("hostname: flow.guest.address, port","hostname: ipv4_string(flow.guest_ip), port"),
("start_outbound_tcp(guest: Attachment, ip:","start_outbound_tcp(ip:"),
('''      key,
      guest,
      guest_port: segment''','''      key,
      link: ip.peer,
      guest_ip: ip.source,
      guest_port: segment'''),
("${guest.address}:${flow.guest_port}","${ipv4_string(flow.guest_ip)}:${flow.guest_port}"),
('ip.destination === GATEWAY_IP ? "127.0.0.1" : ipv4_string(ip.destination)','ipv4_string(ip.destination)'),
("receive_tcp(ip: ParsedIpPacket, source_mac: MacAddress)","receive_tcp(ip: ParsedIpPacket)"),
('''    const guest = attachments.get(ip.source);
    if (!guest) return;
    // The latest frame is authoritative if a guest's NIC address changed.
    if (source_mac.some((byte, index) => byte !== guest.mac_address[index])) return;
''',''),
('''    if (flow) {
      process_tcp''','''    if (flow) {
      if (flow.link.port !== ip.peer.port) return;
      process_tcp'''),
("start_outbound_tcp(guest, ip, segment)","start_outbound_tcp(ip, segment)"),
("send_ip(source_mac, ip.destination","send_ip(ip.peer.mac, ip.destination"),
('''  function connect_tcp(options: TcpConnectOptions): Promise<TcpConnection> {
    if (options.signal?.aborted) return Promise.reject(options.signal.reason);
    if (!valid_port(options.port)) return Promise.reject(new TypeError("invalid TCP port"));
    let address: number;
    try {
      address = ipv4_number(options.hostname);
    } catch (error) {
      return Promise.reject(error);
    }
    const guest = attachments.get(address);
    if (!guest)
      return Promise.reject(new Error(`${options.hostname} is not attached to this network`));
''','''  /** Aborts the connection, pending or not, when `signal` aborts. */
  async function connect_tcp(
    options: TcpConnectOptions,
    signal: AbortSignal,
  ): Promise<TcpConnection> {
    if (!valid_port(options.port)) throw new TypeError("invalid TCP port");
    const guest_ip = ipv4_number(options.hostname);
    const link = await resolve(guest_ip, signal);
    signal.throwIfAborted();
'''),
("tcp_key(guest.ip, options.port, GATEWAY_IP, candidate)","tcp_key(guest_ip, options.port, host_ip, candidate)"),
("tcp_key(guest.ip, options.port, GATEWAY_IP, port)","tcp_key(guest_ip, options.port, host_ip, port)"),
('''      key,
      guest,
      guest_port: options''','''      key,
      link,
      guest_ip,
      guest_port: options'''),
("peer_ip: GATEWAY_IP","peer_ip: host_ip"),
('''    if (options.signal) {
      const abort = () => abort_tcp_flow(flow, options.signal!.reason);
      options.signal.addEventListener("abort", abort, { once: true });
      flow.remove_external_abort = () => options.signal!.removeEventListener("abort", abort);
    }
''','''    const abort = () => abort_tcp_flow(flow, signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    flow.remove_external_abort = () => signal.removeEventListener("abort", abort);
'''),
("    return send_next(flow, () => deliver(flow, TcpFlag.SYN)).then(() => connection);","    await send_next(flow, () => deliver(flow, TcpFlag.SYN));\n    return connection;"),
)
wr("tcp.ts",s)

# ipv4.ts
s=rd("ipv4.ts")
s=sub(s,('import type { EthernetNetwork, EthernetPort, MacAddress }','import type { EthernetPort, MacAddress }'),
('import { checksum, IpProtocol, type Attachment, type ParsedIpPacket } from "./ip.ts";','import { echo_reply } from "./icmp.ts";\nimport { checksum, IpProtocol, type LinkPeer, type ParsedIpPacket } from "./ip.ts";'),
('import { udp_endpoint, type ParsedUdpDatagram } from','import { udp_endpoint } from'),
("const GATEWAY_MAC: MacAddress = [0x02, 0, 0, 0, 0, 1];\n",""),
("interface IpReassembly {\n","interface IpReassembly {\n  readonly port: AbortSignal;\n"),
("interface ParsedIpFragment extends ParsedIpPacket {",'interface ParsedIpFragment extends Omit<ParsedIpPacket, "peer"> {'),
("source: [...GATEWAY_MAC]","source: [...mac_address]"),
("reassemble_ip(fragment: ParsedIpFragment): ParsedIpPacket | undefined {","reassemble_ip(fragment: ParsedIpFragment, peer: LinkPeer): ParsedIpPacket | undefined {"),
("      return fragment;","      return { ...fragment, peer };"),
("      reassembly = {\n","      reassembly = {\n        port: peer.port,\n"),
("      protocol: reassembly.protocol,\n      payload,\n","      protocol: reassembly.protocol,\n      payload,\n      peer,\n"),
)
a=s.index("/** What the host needs"); b=s.index("  const ip_reassemblies")
s=s[:a]+'''/** A switch that also says which of its ports sent a frame. */
interface Ipv4Link {
  /** `port` is the same for every frame from one port, and aborts when that closes. */
  addPort(receive: (frame: Uint8Array, port: AbortSignal) => void): EthernetPort;
}

interface Ipv4HostOptions {
  readonly ip: number;
  readonly mac_address: MacAddress;
  /**
   * Handles every TCP connection that a guest opens through the host, or to
   * the host itself.
   */
  connectTcp(session: TcpSession): void | PromiseLike<void>;
}

/**
 * An IPv4 host on a switch. It answers pings, talks TCP and UDP to others on
 * the switch, and is the gateway for their TCP connections to everyone else.
 */
export function ipv4_host(link: Ipv4Link, { ip, mac_address, connectTcp }: Ipv4HostOptions) {
  const { receive_arp, resolve, forget_peers } = arp_endpoint({
    ip,
    mac_address,
    send: (frame) => switch_port.send(frame),
  });
  const { receive_tcp, connect_tcp, abort_tcp_flows } = tcp_endpoint({
    ip,
    allocate_port,
    resolve,
    send_ip,
    connectTcp,
  });
  const { receive_udp, bind_udp, connect_udp } = udp_endpoint({
    ip,
    allocate_port,
    resolve,
    send_ip,
  });
  const known_ports = new WeakSet<AbortSignal>();
'''+s[b:]
s=s.replace("gateway.send","switch_port.send")
a=s.index("  function receive_frame(")
s=s[:a]+'''  /** Ends everything that came from `port`. */
  function forget_port(port: AbortSignal) {
    forget_peers(port);
    abort_tcp_flows(port);
    for (const [key, reassembly] of ip_reassemblies) {
      if (reassembly.port === port) discard_ip_reassembly(key);
    }
  }

  function receive_ip(frame: Uint8Array, peer: LinkPeer) {
    const fragment = parse_ip(frame);
    if (!fragment) return;
    const packet = reassemble_ip(fragment, peer);
    if (!packet) return;
    if (packet.protocol === IpProtocol.TCP) receive_tcp(packet);
    else if (packet.protocol === IpProtocol.UDP) receive_udp(packet);
    else if (packet.protocol === IpProtocol.ICMP && packet.destination === ip) {
      const reply = echo_reply(packet.payload);
      if (reply) void send_ip(peer.mac, ip, packet.source, IpProtocol.ICMP, reply).catch(() => {});
    }
  }

  const switch_port = link.addPort((frame, port) => {
    if (!known_ports.has(port)) {
      known_ports.add(port);
      port.addEventListener("abort", () => forget_port(port), { once: true });
    }
    const { destination, source, type } = new EthernetHeader(frame);
    const peer: LinkPeer = { mac: source as unknown as MacAddress, port };
    if (type === EthernetType.ARP) receive_arp(frame, peer);
    // A switch also passes on frames for others that it does not know.
    else if (destination.every((byte, index) => byte === mac_address[index])) {
      receive_ip(frame, peer);
    }
  });

  return { bind_udp, connect_tcp, connect_udp };
}
'''
s=sub(s,('  if (new EthernetHeader(frame).type !== EthernetType.IPv4) return;\n',''),
("    else if (destination.every((byte, index) => byte === mac_address[index])) {","    else if (\n type === EthernetType.IPv4 && destination.every((byte, index) => byte === mac_address[index])) {"))
wr("ipv4.ts",s)

# network.ts
s=rd("network.ts")
s=sub(s,('''import {
  ethernetDevice,
  ethernetNetwork,
''','''import {
  ethernetDevice,
  ethernetNetwork,
  type EthernetDevice,
'''),
('import { GATEWAY_ADDRESS, GATEWAY_IP, IpProtocol, ipv4_number, type Attachment } from "./ip.ts";','import { ipv4_number } from "./ip.ts";'),
('''import {
  udp_datagram,
  type ParsedUdpDatagram,
  type UdpConnection,
  type UdpConnectOptions,
} from "./udp.ts";
''','''import type { UdpConnection, UdpConnectOptions } from "./udp.ts";

const GATEWAY_ADDRESS = "192.0.2.1";
const GATEWAY_MAC: MacAddress = [0x02, 0, 0, 0, 0, 1];
'''),
('''const do_attach_guest =''','''interface Attachment {
  readonly address: string;
  readonly device: EthernetDevice;
  close(): void;
}

const do_attach_guest ='''),
('''  const attachments = new Map<number, Attachment>();
  const host = ipv4_host(ethernet, { attachments, connectTcp, receive_dns });
''','''  /** The guests by address. Each aborts when its guest is detached. */
  const guests = new Map<string, AbortController>();
  /** The same guests by MAC address, so that the host can tell their ports apart. */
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
  host.bind_udp(53, receive_dns);
'''),
('''receive_dns(guest: Attachment, datagram: ParsedUdpDatagram) {''','''receive_dns(query: Uint8Array, reply: (response: Uint8Array) => Promise<void>) {'''),
('decode_dns_name(datagram.payload, 12)','decode_dns_name(query, 12)'),
('''      const response = dns_response(datagram.payload, await resolveDns(hostname));
      const udp = udp_datagram(53, datagram.source_port, response);
      await host.send_ip(guest.mac_address, GATEWAY_IP, guest.ip, IpProtocol.UDP, udp);
''','''      await reply(dns_response(query, await resolveDns(hostname)));
'''),
('''      return options.transport === "udp" ? host.connect_udp(options) : host.connect_tcp(options);
''','''      const guest = guests.get(options.hostname);
      if (!guest) {
        return Promise.reject(new Error(`${options.hostname} is not attached to this network`));
      }
      if (options.transport === "udp") return host.connect_udp(options, guest.signal);
      const signals = options.signal ? [options.signal, guest.signal] : [guest.signal];
      return host.connect_tcp(options, AbortSignal.any(signals));
'''),
)
a=s.index("      const ip = ipv4_number(address);"); b=s.index("    [dispose]() {")
s=s[:a]+'''      const mac_address: MacAddress = [0x02, 0, 0, 0, 0, suffix];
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
'''+s[b:]
wr("network.ts",s)
