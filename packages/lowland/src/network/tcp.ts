// SPDX-License-Identifier: MIT

import { checksum } from "../internal/checksum.ts";
import { Bytes, Struct, U16BE, U32BE, U8 } from "../bytes/index.ts";
import {
  IpProtocol,
  PortAllocator,
  binding,
  ipv4String,
  onAbort,
  validPort,
  type IpLayer,
  type IpPacket,
  type LinkPeer,
} from "./inet.ts";
import { TcpFlag, TcpFlow, type TcpOutgoingSegment } from "./tcp-flow.ts";
import type { Binding, TcpConnection, TcpHandler, TcpSession } from "./types.ts";

class TcpHeader extends Struct({
  source_port: U16BE,
  destination_port: U16BE,
  sequence: U32BE,
  acknowledgement: U32BE,
  data_offset: U8,
  flags: U8,
  window: U16BE,
  header_checksum: U16BE,
  urgent_pointer: U16BE,
}) {}

class TcpPseudoHeader extends Struct({
  source: U32BE,
  destination: U32BE,
  zero: U8,
  protocol: U8,
  length: U16BE,
}) {}

/** Advertised on SYNs: a full Ethernet frame. Without it peers assume 536. */
const TCP_ADVERTISED_MSS = 1460;

interface ParsedTcpSegment {
  source_port: number;
  destination_port: number;
  sequence: number;
  acknowledgement: number;
  flags: number;
  window: number;
  payload: Uint8Array;
}

function parse_tcp(payload: Uint8Array): ParsedTcpSegment | undefined {
  if (payload.byteLength < TcpHeader.size) return;
  const header = new TcpHeader(payload);
  const header_length = (header.data_offset >>> 4) * 4;
  if (header_length < TcpHeader.size || header_length > payload.byteLength) return;
  return {
    source_port: header.source_port,
    destination_port: header.destination_port,
    sequence: header.sequence,
    acknowledgement: header.acknowledgement,
    flags: header.flags,
    window: header.window,
    payload: payload.subarray(header_length),
  };
}

function tcp_segment(
  source: number,
  destination: number,
  source_port: number,
  destination_port: number,
  segment: TcpOutgoingSegment,
) {
  const options =
    segment.flags & TcpFlag.SYN
      ? Uint8Array.of(2, 4, TCP_ADVERTISED_MSS >>> 8, TCP_ADVERTISED_MSS & 0xff)
      : new Uint8Array();
  const length = TcpHeader.size + options.byteLength + segment.payload.byteLength;
  const pseudo = new Bytes(TcpPseudoHeader.size);
  pseudo.alloc(TcpPseudoHeader).value = {
    source,
    destination,
    zero: 0,
    protocol: IpProtocol.TCP,
    length,
  };
  const bytes = new Bytes(length);
  const header = bytes.alloc(TcpHeader);
  header.value = {
    source_port,
    destination_port,
    sequence: segment.sequence,
    acknowledgement: segment.acknowledgement,
    data_offset: ((TcpHeader.size + options.byteLength) / 4) << 4,
    flags: segment.flags,
    window: segment.window,
    header_checksum: 0,
    urgent_pointer: 0,
  };
  bytes.append(options);
  bytes.append(segment.payload);
  header.value.header_checksum = checksum(pseudo.array, bytes.array);
  return bytes.array;
}

function random_sequence() {
  return crypto.getRandomValues(new Uint32Array(1))[0]!;
}

function flow_key(remote: number, remote_port: number, local: number, local_port: number) {
  return `${remote}:${remote_port}:${local}:${local_port}`;
}

interface FlowRecord {
  readonly flow: TcpFlow;
  readonly peer: LinkPeer;
  /** Set while a session handler runs; it outlives a graceful close. */
  handling: boolean;
  release?: () => void;
}

/**
 * The TCP half of an IPv4 host: flows keyed by their 4-tuple, local
 * listeners, and a forwarding handler for connections to other addresses
 * sent through this host.
 */
export class TcpLayer {
  private readonly ip: IpLayer;
  private readonly flows = new Map<string, FlowRecord>();
  /** Every record whose flow or handler is still live. */
  private readonly records = new Set<FlowRecord>();
  private readonly listeners = new Map<number, TcpHandler>();
  private readonly ports = new PortAllocator();
  private forwarder?: TcpHandler;
  private closed = false;

  constructor(ip: IpLayer) {
    this.ip = ip;
  }

  private track(record: FlowRecord) {
    this.records.add(record);
    record.release = onAbort(record.peer.signal, () =>
      record.flow.detach(new Error("TCP peer left the network")),
    );
  }

  private settle(record: FlowRecord) {
    if (record.handling || !record.flow.closed) return;
    record.release?.();
    this.records.delete(record);
  }

  private createFlow(
    peer: LinkPeer,
    remote: number,
    remote_port: number,
    local: number,
    local_port: number,
    init: {
      activeOpen: boolean;
      initialReceiveSequence: number;
      peerWindow: number;
      handling: boolean;
    },
  ) {
    const key = flow_key(remote, remote_port, local, local_port);
    let record!: FlowRecord;
    const flow = new TcpFlow({
      key,
      localAddr: { transport: "tcp", hostname: ipv4String(local), port: local_port },
      remoteAddr: { transport: "tcp", hostname: ipv4String(remote), port: remote_port },
      initialSendSequence: random_sequence(),
      initialReceiveSequence: init.initialReceiveSequence,
      peerWindow: init.peerWindow,
      activeOpen: init.activeOpen,
      send: (segment) =>
        this.ip.send(
          peer.mac,
          local,
          remote,
          IpProtocol.TCP,
          tcp_segment(local, remote, local_port, remote_port, segment),
        ),
      onClose: () => {
        if (this.flows.get(key) === record) this.flows.delete(key);
        this.settle(record);
      },
    });
    record = { flow, peer, handling: init.handling };
    this.flows.set(key, record);
    this.track(record);
    return record;
  }

  private reset(packet: IpPacket, segment: ParsedTcpSegment) {
    // RFC 9293 section 3.10.7.1: answer a segment for no connection with RST.
    const consumed =
      segment.payload.byteLength +
      (segment.flags & TcpFlag.SYN ? 1 : 0) +
      (segment.flags & TcpFlag.FIN ? 1 : 0);
    const reply: TcpOutgoingSegment =
      segment.flags & TcpFlag.ACK
        ? {
            sequence: segment.acknowledgement,
            acknowledgement: 0,
            flags: TcpFlag.RST,
            window: 0,
            payload: new Uint8Array(),
          }
        : {
            sequence: 0,
            acknowledgement: (segment.sequence + consumed) >>> 0,
            flags: TcpFlag.RST | TcpFlag.ACK,
            window: 0,
            payload: new Uint8Array(),
          };
    void this.ip
      .send(
        packet.mac,
        packet.destination,
        packet.source,
        IpProtocol.TCP,
        tcp_segment(
          packet.destination,
          packet.source,
          segment.destination_port,
          segment.source_port,
          reply,
        ),
      )
      .catch(() => {});
  }

  private accept(packet: IpPacket, segment: ParsedTcpSegment, handler: TcpHandler) {
    const record = this.createFlow(
      { mac: packet.mac, signal: packet.signal },
      packet.source,
      segment.source_port,
      packet.destination,
      segment.destination_port,
      {
        activeOpen: false,
        initialReceiveSequence: (segment.sequence + 1) >>> 0,
        peerWindow: segment.window,
        handling: true,
      },
    );
    const { flow } = record;
    const target = { hostname: ipv4String(packet.destination), port: segment.destination_port };
    flow.startAccept(
      `timed out accepting TCP from ${ipv4String(packet.source)}:${segment.source_port} to ${target.hostname}:${target.port}`,
    );
    const streams = flow.connection();
    const session: TcpSession = {
      target,
      readable: streams.readable,
      writable: streams.writable,
      signal: flow.signal,
    };
    Promise.resolve()
      .then(() => handler(session))
      .finally(() => {
        record.handling = false;
        this.settle(record);
      })
      .then(
        () => flow.handlerFinished(),
        (error) => flow.handlerFailed(error),
      );
  }

  receive(packet: IpPacket) {
    if (this.closed || packet.broadcast) return;
    const segment = parse_tcp(packet.payload);
    if (!segment) return;
    const key = flow_key(
      packet.source,
      segment.source_port,
      packet.destination,
      segment.destination_port,
    );
    const record = this.flows.get(key);
    if (record) {
      // Only the port that owns the flow may drive it.
      if (record.peer.signal !== packet.signal) return;
      try {
        record.flow.onPacket(segment);
      } catch (error) {
        record.flow.abort(error);
      }
      return;
    }
    if (segment.flags & TcpFlag.RST) return;
    if (segment.flags & TcpFlag.SYN && !(segment.flags & TcpFlag.ACK)) {
      const handler = packet.local ? this.listeners.get(segment.destination_port) : this.forwarder;
      if (handler) {
        this.accept(packet, segment, handler);
        return;
      }
    }
    this.reset(packet, segment);
  }

  async connect(address: number, port: number, signal?: AbortSignal): Promise<TcpConnection> {
    if (this.closed) throw new Error("IPv4 host is closed");
    if (!validPort(port)) throw new TypeError("invalid TCP port");
    signal?.throwIfAborted();
    const peer = await this.ip.resolve(address, signal);
    peer.signal.throwIfAborted();
    if (this.closed) throw new Error("IPv4 host is closed");
    signal?.throwIfAborted();
    const local = this.ip.address;
    const local_port = this.ports.allocate(
      (candidate) =>
        this.flows.has(flow_key(address, port, local, candidate)) || this.listeners.has(candidate),
    );
    const { flow } = this.createFlow(peer, address, port, local, local_port, {
      activeOpen: true,
      initialReceiveSequence: 0,
      peerWindow: 0,
      handling: false,
    });
    const handshake = flow.startConnect(`timed out connecting to ${ipv4String(address)}:${port}`);
    if (signal) flow.setExternalAbort(signal);
    return handshake;
  }

  listen(port: number, handler: TcpHandler): Binding {
    if (this.closed) throw new Error("IPv4 host is closed");
    if (!validPort(port)) throw new TypeError("invalid TCP port");
    if (this.listeners.has(port)) throw new Error(`TCP port ${port} is already in use`);
    this.listeners.set(port, handler);
    return binding(() => this.listeners.delete(port));
  }

  forward(handler: TcpHandler): Binding {
    if (this.closed) throw new Error("IPv4 host is closed");
    if (this.forwarder) throw new Error("TCP forwarding already has a handler");
    this.forwarder = handler;
    return binding(() => {
      this.forwarder = undefined;
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.listeners.clear();
    this.forwarder = undefined;
    const error = new Error("IPv4 host closed");
    for (const record of [...this.records]) {
      record.flow.detach(error);
      record.release?.();
    }
    this.records.clear();
    this.flows.clear();
  }
}
