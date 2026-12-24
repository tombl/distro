// SPDX-License-Identifier: MIT

import { checksum } from "../internal/checksum.ts";
import { Struct, U16BE, U32BE, U8 } from "../bytes/index.ts";
import {
  IpProtocol,
  PortAllocator,
  binding,
  onAbort,
  validPort,
  type IpAddress,
  type IpLayer,
  type IpPacket,
  type LinkPeer,
} from "./inet.ts";
import {
  TcpFlag,
  TcpFlow,
  type TcpIncomingSegment,
  type TcpOutgoingSegment,
} from "./tcp-flow.ts";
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

/** What the options of a SYN say the largest segment is. */
function peer_mss(options: Uint8Array) {
  for (let i = 0; i < options.length;) {
    const kind = options[i++]!;
    if (kind === 0) break;
    if (kind === 1) continue;
    const length = options[i++]!;
    if (!length || length < 2 || i + length - 2 > options.length) break;
    if (kind === 2 && length === 4) return (options[i]! << 8) | options[i + 1]!;
    i += length - 2;
  }
  return 0;
}

interface ParsedTcpSegment extends TcpIncomingSegment {
  source_port: number;
  destination_port: number;
}

function parse_tcp<A extends IpAddress>(
  ip: IpLayer<A>,
  payload: Uint8Array,
): ParsedTcpSegment | undefined {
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
    mss:
      header.flags & TcpFlag.SYN
        ? Math.min(
            ip.mss,
            peer_mss(payload.subarray(TcpHeader.size, header_length)) || ip.defaultMss,
          )
        : undefined,
    window: header.window,
    payload: payload.subarray(header_length),
  };
}

function tcp_segment<A extends IpAddress>(
  ip: IpLayer<A>,
  source: A,
  destination: A,
  source_port: number,
  destination_port: number,
  segment: TcpOutgoingSegment,
  offload = false,
) {
  // Without a segment size on the SYN, peers assume 536 bytes, or 1220 over IPv6.
  const options =
    segment.flags & TcpFlag.SYN
      ? Uint8Array.of(2, 4, ip.mss >>> 8, ip.mss & 0xff)
      : new Uint8Array();
  const length = TcpHeader.size + options.byteLength + segment.payload.byteLength;
  const pseudo = ip.pseudoHeader(source, destination, IpProtocol.TCP, length);
  const bytes = new Uint8Array(length);
  TcpHeader.set(new DataView(bytes.buffer), 0, {
    source_port,
    destination_port,
    sequence: segment.sequence,
    acknowledgement: segment.acknowledgement,
    data_offset: ((TcpHeader.size + options.byteLength) / 4) << 4,
    flags: segment.flags,
    window: segment.window,
    header_checksum: 0,
    urgent_pointer: 0,
  });
  bytes.set(options, TcpHeader.size);
  bytes.set(segment.payload, TcpHeader.size + options.length);
  // Virtio CHECKSUM_PARTIAL starts with the uncomplemented pseudo-header sum.
  new TcpHeader(bytes).header_checksum = offload
    ? ~checksum(pseudo) & 0xffff
    : checksum(pseudo, bytes);
  return bytes;
}

function random_sequence() {
  return crypto.getRandomValues(new Uint32Array(1))[0]!;
}

function flow_key(remote: IpAddress, remote_port: number, local: IpAddress, local_port: number) {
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
 * The TCP half of an IP host: flows keyed by their 4-tuple, local
 * listeners, and a forwarding handler for connections to other addresses
 * sent through this host.
 */
export class TcpLayer<A extends IpAddress> {
  private readonly ip: IpLayer<A>;
  // Keep only the final ACK, not the streams, to answer a retransmitted FIN.
  private readonly closed_flows = new Map<
    string,
    { peer: AbortSignal; ack: TcpOutgoingSegment; expires: number }
  >();
  private readonly flows = new Map<string, FlowRecord>();
  /** Every record whose flow or handler is still live. */
  private readonly records = new Set<FlowRecord>();
  private readonly listeners = new Map<number, TcpHandler>();
  private readonly ports = new PortAllocator();
  private forwarder?: TcpHandler;
  private closed = false;

  constructor(ip: IpLayer<A>) {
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
    remote: A,
    remote_port: number,
    local: A,
    local_port: number,
    init: {
      activeOpen: boolean;
      initialReceiveSequence: number;
      peerWindow: number;
      peerMss?: number;
      handling: boolean;
    },
  ) {
    const key = flow_key(remote, remote_port, local, local_port);
    let record!: FlowRecord;
    this.closed_flows.delete(key);
    const flow = new TcpFlow({
      key,
      localAddr: { transport: "tcp", hostname: this.ip.format(local), port: local_port },
      remoteAddr: { transport: "tcp", hostname: this.ip.format(remote), port: remote_port },
      initialSendSequence: random_sequence(),
      initialReceiveSequence: init.initialReceiveSequence,
      peerWindow: init.peerWindow,
      peerMss: init.peerMss,
      activeOpen: init.activeOpen,
      offload: this.ip.canOffload(peer),
      send: (segment, size) =>
        this.ip.send(
          peer.mac,
          local,
          remote,
          IpProtocol.TCP,
          tcp_segment(
            this.ip,
            local,
            remote,
            local_port,
            remote_port,
            segment,
            size !== undefined,
          ),
          size,
        ),
      onClose: (ack) => {
        if (ack) {
          if (this.closed_flows.size >= 256)
            this.closed_flows.delete(this.closed_flows.keys().next().value!);
          this.closed_flows.set(key, {
            peer: peer.signal,
            ack,
            expires: performance.now() + 60_000,
          });
        }
        if (this.flows.get(key) === record) this.flows.delete(key);
        this.settle(record);
      },
    });
    record = { flow, peer, handling: init.handling };
    this.flows.set(key, record);
    this.track(record);
    return record;
  }

  private reply(packet: IpPacket<A>, segment: ParsedTcpSegment, ack?: TcpOutgoingSegment) {
    // RFC 9293 section 3.10.7.1: answer a segment for no connection with RST.
    const consumed =
      segment.payload.byteLength +
      (segment.flags & TcpFlag.SYN ? 1 : 0) +
      (segment.flags & TcpFlag.FIN ? 1 : 0);
    const reply: TcpOutgoingSegment =
      ack ??
      (segment.flags & TcpFlag.ACK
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
          });
    void this.ip
      .send(
        packet.mac,
        packet.destination,
        packet.source,
        IpProtocol.TCP,
        tcp_segment(
          this.ip,
          packet.destination,
          packet.source,
          segment.destination_port,
          segment.source_port,
          reply,
        ),
      )
      .catch(() => {});
  }

  private accept(packet: IpPacket<A>, segment: ParsedTcpSegment, handler: TcpHandler) {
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
        peerMss: segment.mss,
        handling: true,
      },
    );
    const { flow } = record;
    const target = { hostname: this.ip.format(packet.destination), port: segment.destination_port };
    flow.startAccept(
      `timed out accepting TCP from ${this.ip.format(packet.source)}:${segment.source_port} to ${target.hostname}:${target.port}`,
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

  receive(packet: IpPacket<A>) {
    if (this.closed || packet.broadcast) return;
    const segment = parse_tcp(this.ip, packet.payload);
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
    const last = this.closed_flows.get(key);
    if (
      last?.peer === packet.signal &&
      last.expires > performance.now() &&
      !(segment.flags & TcpFlag.SYN)
    ) {
      if (
        segment.flags & TcpFlag.FIN &&
        (segment.sequence + segment.payload.length + 1) >>> 0 === last.ack.acknowledgement
      )
        this.reply(packet, segment, last.ack);
      return;
    }
    this.reply(packet, segment);
  }

  async connect(address: A, port: number, signal?: AbortSignal): Promise<TcpConnection> {
    if (this.closed) throw new Error(`${this.ip.name} host is closed`);
    if (!validPort(port)) throw new TypeError("invalid TCP port");
    signal?.throwIfAborted();
    const peer = await this.ip.resolve(address, signal);
    peer.signal.throwIfAborted();
    if (this.closed) throw new Error(`${this.ip.name} host is closed`);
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
    const handshake = flow.startConnect(`timed out connecting to ${this.ip.format(address)}:${port}`);
    if (signal) flow.setExternalAbort(signal);
    return handshake;
  }

  listen(port: number, handler: TcpHandler): Binding {
    if (this.closed) throw new Error(`${this.ip.name} host is closed`);
    if (!validPort(port)) throw new TypeError("invalid TCP port");
    if (this.listeners.has(port)) throw new Error(`TCP port ${port} is already in use`);
    this.listeners.set(port, handler);
    return binding(() => this.listeners.delete(port));
  }

  forward(handler: TcpHandler): Binding {
    if (this.closed) throw new Error(`${this.ip.name} host is closed`);
    if (this.forwarder) throw new Error("TCP forwarding already has a handler");
    this.forwarder = handler;
    return binding(() => {
      this.forwarder = undefined;
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.closed_flows.clear();
    this.listeners.clear();
    this.forwarder = undefined;
    const error = new Error(`${this.ip.name} host closed`);
    for (const record of [...this.records]) {
      record.flow.detach(error);
      record.release?.();
    }
    this.records.clear();
    this.flows.clear();
  }
}
