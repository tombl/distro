// SPDX-License-Identifier: MIT

import { checksum } from "../internal/checksum.ts";
import { Bytes, Struct, U16BE, U32BE, U8 } from "../bytes/index.ts";
import type { MacAddress } from "../internal/ethernet.ts";
import {
  BROADCAST_MAC,
  IpProtocol,
  PortAllocator,
  binding,
  ipv4Number,
  ipv4String,
  onAbort,
  validPort,
  type IpLayer,
  type IpPacket,
  type LinkPeer,
} from "./inet.ts";
import type { Binding, UdpConnection, UdpDatagram, UdpHandler, UdpSession } from "./types.ts";

class UdpHeader extends Struct({
  source_port: U16BE,
  destination_port: U16BE,
  length: U16BE,
  header_checksum: U16BE,
}) {}

class UdpPseudoHeader extends Struct({
  source: U32BE,
  destination: U32BE,
  zero: U8,
  protocol: U8,
  length: U16BE,
}) {}

/** Each UDP stream retains at most this many datagrams, then tail-drops. */
const UDP_QUEUE_CAP = 64;
/** A forwarded flow with no datagram either way for this long expires. */
const UDP_IDLE_MS = 60_000;
/**
 * Forwarded flows open at once. One more ends the least recently used. Each
 * can hold a host socket, and a process may often open only 1,024 files.
 */
const MAX_UDP_SESSIONS = 256;
/** The largest payload one IPv4 datagram can carry over UDP. */
const UDP_MAX_PAYLOAD = 0xffff - 20 - UdpHeader.size;

interface ParsedUdpDatagram {
  source_port: number;
  destination_port: number;
  payload: Uint8Array;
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

function udp_datagram(
  source: number,
  destination: number,
  source_port: number,
  destination_port: number,
  payload: Uint8Array,
) {
  if (payload.byteLength > UDP_MAX_PAYLOAD) throw new RangeError("UDP datagram is too large");
  const length = UdpHeader.size + payload.byteLength;
  const pseudo = new Bytes(UdpPseudoHeader.size);
  pseudo.alloc(UdpPseudoHeader).value = {
    source,
    destination,
    zero: 0,
    protocol: IpProtocol.UDP,
    length,
  };
  const datagram = new Bytes(length);
  const header = datagram.alloc(UdpHeader);
  header.value = {
    source_port,
    destination_port,
    length,
    header_checksum: 0,
  };
  datagram.append(payload);
  // RFC 768: a computed zero is sent as all ones; zero means "no checksum".
  header.value.header_checksum = checksum(pseudo.array, datagram.array) || 0xffff;
  return datagram.array;
}

function flow_key(remote: number, remote_port: number, local: number, local_port: number) {
  return `${remote}:${remote_port}:${local}:${local_port}`;
}

interface UdpFlowOptions {
  readonly local: number;
  readonly local_port: number;
  readonly remote: number;
  readonly remote_port: number;
  readonly peer: LinkPeer;
  /** Expire after this long without a datagram either way. */
  readonly idle?: number;
  send(payload: Uint8Array): Promise<void>;
  onClose(): void;
}

/** One pair of UDP endpoints, as a connection or a forwarded session. */
class UdpFlow {
  readonly key: string;
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  readonly signal: AbortSignal;
  readonly peer: LinkPeer;
  private readonly options: UdpFlowOptions;
  private readonly abort_controller = new AbortController();
  private controller!: ReadableStreamDefaultController<Uint8Array>;
  private writable_controller!: WritableStreamDefaultController;
  private readonly release_peer: () => void;
  private idle_timer?: ReturnType<typeof setTimeout>;
  last_activity = Date.now();
  closed = false;

  constructor(options: UdpFlowOptions) {
    this.options = options;
    this.peer = options.peer;
    this.key = flow_key(options.remote, options.remote_port, options.local, options.local_port);
    this.signal = this.abort_controller.signal;
    this.readable = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          this.controller = controller;
        },
        cancel: () => this.close(),
      },
      { highWaterMark: UDP_QUEUE_CAP, size: () => 1 },
    );
    this.writable = new WritableStream<Uint8Array>({
      start: (controller) => {
        this.writable_controller = controller;
      },
      write: async (chunk) => {
        if (this.closed) throw new Error("UDP flow is closed");
        this.touch();
        await options.send(chunk);
      },
      close: () => this.close(),
      abort: () => this.close(),
    });
    this.release_peer = onAbort(options.peer.signal, () =>
      this.close(new Error("UDP peer left the network")),
    );
    if (options.idle !== undefined) this.scheduleIdle(options.idle);
  }

  private scheduleIdle(delay: number) {
    this.idle_timer = setTimeout(() => {
      const idle = this.options.idle!;
      const remaining = this.last_activity + idle - Date.now();
      if (remaining > 0) this.scheduleIdle(remaining);
      else this.close(new Error("UDP session expired"));
    }, delay);
  }

  private touch() {
    this.last_activity = Date.now();
  }

  deliver(payload: Uint8Array) {
    if (this.closed) return;
    this.touch();
    if ((this.controller.desiredSize ?? 0) > 0) this.controller.enqueue(payload.slice());
  }

  /** Ends the flow. Every end aborts its signal: UDP has no graceful close. */
  close(error: unknown = new Error("UDP flow closed")) {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.idle_timer);
    this.release_peer();
    this.options.onClose();
    try {
      this.controller.close();
    } catch {
      // Already cancelled.
    }
    this.writable_controller.error(error);
    this.abort_controller.abort(error);
  }
}

/**
 * The UDP half of an IPv4 host: connected flows, bound ports that see each
 * datagram, and forwarded sessions for other addresses sent through this
 * host.
 */
export class UdpLayer {
  private readonly ip: IpLayer;
  private readonly flows = new Map<string, UdpFlow>();
  private readonly sessions = new Set<UdpFlow>();
  private readonly connection_ports = new Set<number>();
  private readonly bindings = new Map<number, (packet: UdpDatagram) => void | PromiseLike<void>>();
  private readonly ports = new PortAllocator();
  private forwarder?: UdpHandler;
  private closed = false;

  constructor(ip: IpLayer) {
    this.ip = ip;
  }

  private send(
    mac: MacAddress,
    source: number,
    destination: number,
    source_port: number,
    destination_port: number,
    payload: Uint8Array,
  ) {
    return this.ip.send(
      mac,
      source,
      destination,
      IpProtocol.UDP,
      udp_datagram(source, destination, source_port, destination_port, payload),
    );
  }

  private createFlow(
    peer: LinkPeer,
    remote: number,
    remote_port: number,
    local: number,
    local_port: number,
    idle: number | undefined,
    onClose: () => void = () => {},
  ) {
    const flow: UdpFlow = new UdpFlow({
      local,
      local_port,
      remote,
      remote_port,
      peer,
      idle,
      send: (payload) => this.send(peer.mac, local, remote, local_port, remote_port, payload),
      onClose: () => {
        if (this.flows.get(flow.key) === flow) this.flows.delete(flow.key);
        onClose();
      },
    });
    this.flows.set(flow.key, flow);
    return flow;
  }

  private datagram(packet: IpPacket, datagram: ParsedUdpDatagram): UdpDatagram {
    const source = { hostname: ipv4String(packet.source), port: datagram.source_port };
    const local_port = datagram.destination_port;
    return {
      data: datagram.payload.slice(),
      source,
      target: { hostname: ipv4String(packet.destination), port: local_port },
      macAddress: [...packet.mac] as unknown as MacAddress,
      signal: packet.signal,
      reply: async (data, destination = {}) => {
        if (this.closed) throw new Error("IPv4 host is closed");
        packet.signal.throwIfAborted();
        const address = ipv4Number(destination.hostname ?? source.hostname);
        const port = destination.port ?? source.port;
        if (!validPort(port)) throw new TypeError("invalid UDP port");
        const mac =
          destination.macAddress ?? (this.ip.isBroadcast(address) ? BROADCAST_MAC : packet.mac);
        await this.send(mac, this.ip.address, address, local_port, port, data);
      },
    };
  }

  private startSession(packet: IpPacket, datagram: ParsedUdpDatagram, handler: UdpHandler) {
    if (this.sessions.size === MAX_UDP_SESSIONS) {
      [...this.sessions]
        .reduce((oldest, flow) => (flow.last_activity < oldest.last_activity ? flow : oldest))
        .close(new Error("UDP session replaced by a newer one"));
    }
    const flow = this.createFlow(
      { mac: packet.mac, signal: packet.signal },
      packet.source,
      datagram.source_port,
      packet.destination,
      datagram.destination_port,
      UDP_IDLE_MS,
      () => this.sessions.delete(flow),
    );
    this.sessions.add(flow);
    const session: UdpSession = {
      target: { hostname: ipv4String(packet.destination), port: datagram.destination_port },
      readable: flow.readable,
      writable: flow.writable,
      signal: flow.signal,
    };
    flow.deliver(datagram.payload);
    Promise.resolve()
      .then(() => handler(session))
      .then(
        () => flow.close(),
        (error) => flow.close(error ?? new Error("UDP session handler failed")),
      );
  }

  receive(packet: IpPacket) {
    if (this.closed) return;
    const datagram = parse_udp(packet.payload);
    if (!datagram || datagram.destination_port === 0) return;
    if (!packet.broadcast) {
      const flow = this.flows.get(
        flow_key(
          packet.source,
          datagram.source_port,
          packet.destination,
          datagram.destination_port,
        ),
      );
      // Only the port that owns the flow may feed it.
      if (flow) {
        if (flow.peer.signal === packet.signal) flow.deliver(datagram.payload);
        return;
      }
    }
    if (packet.local || packet.broadcast) {
      const binding = this.bindings.get(datagram.destination_port);
      if (binding) {
        const received = this.datagram(packet, datagram);
        void Promise.resolve()
          .then(() => binding(received))
          .catch(() => {});
        return;
      }
    }
    if (!packet.local && !packet.broadcast && this.forwarder)
      this.startSession(packet, datagram, this.forwarder);
  }

  async connect(address: number, port: number, signal?: AbortSignal): Promise<UdpConnection> {
    if (this.closed) throw new Error("IPv4 host is closed");
    if (!validPort(port)) throw new TypeError("invalid UDP port");
    signal?.throwIfAborted();
    const peer = await this.ip.resolve(address, signal);
    peer.signal.throwIfAborted();
    if (this.closed) throw new Error("IPv4 host is closed");
    signal?.throwIfAborted();
    const local = this.ip.address;
    const local_port = this.ports.allocate(
      (candidate) => this.bindings.has(candidate) || this.connection_ports.has(candidate),
    );
    this.connection_ports.add(local_port);
    let release_signal = () => {};
    const flow = this.createFlow(peer, address, port, local, local_port, undefined, () => {
      release_signal();
      this.connection_ports.delete(local_port);
    });
    if (signal) release_signal = onAbort(signal, () => flow.close(signal.reason));
    return {
      readable: flow.readable,
      writable: flow.writable,
      localAddr: { transport: "udp", hostname: ipv4String(local), port: local_port },
      remoteAddr: { transport: "udp", hostname: ipv4String(address), port },
      close: () => flow.close(),
    };
  }

  bind(port: number, handler: (packet: UdpDatagram) => void | PromiseLike<void>): Binding {
    if (this.closed) throw new Error("IPv4 host is closed");
    if (!validPort(port)) throw new TypeError("invalid UDP port");
    if (this.bindings.has(port) || this.connection_ports.has(port)) {
      throw new Error(`UDP port ${port} is already in use`);
    }
    this.bindings.set(port, handler);
    return binding(() => this.bindings.delete(port));
  }

  forward(handler: UdpHandler): Binding {
    if (this.closed) throw new Error("IPv4 host is closed");
    if (this.forwarder) throw new Error("UDP forwarding already has a handler");
    this.forwarder = handler;
    return binding(() => {
      this.forwarder = undefined;
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.bindings.clear();
    this.forwarder = undefined;
    const error = new Error("IPv4 host closed");
    for (const flow of [...this.flows.values()]) flow.close(error);
    this.flows.clear();
  }
}
