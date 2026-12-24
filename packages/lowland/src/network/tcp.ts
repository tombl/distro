import { Bytes, Struct, U16BE, U32BE, U8 } from "../bytes/index.ts";
import type { MacAddress } from "../devices/net.ts";
import {
  checksum,
  GATEWAY_ADDRESS,
  GATEWAY_IP,
  IpProtocol,
  ipv4_number,
  ipv4_string,
  valid_port,
  type Attachment,
  type NetworkAddress,
  type ParsedIpPacket,
} from "./ip.ts";

const TCP_MSS = 1200;
const TCP_RECEIVE_WINDOW = 0xffff;
const TCP_TIMEOUT_MS = 30_000;

const TcpFlag = { FIN: 0x01, SYN: 0x02, RST: 0x04, PSH: 0x08, ACK: 0x10 } as const;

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

export interface TcpConnectOptions {
  /** The guest's address on the network, e.g. `attachment.address`. */
  hostname: string;
  port: number;
  transport?: "tcp";
  /** Aborts the pending connection and any connection it establishes. */
  signal?: AbortSignal;
}

/** One lazily established, supervised outbound guest TCP session. */
export interface TcpSession {
  /**
   * The destination the guest connected to. `hostname` is always an IPv4
   * address, never a name: guests resolve names through `resolveDns` before
   * connecting. Connections to the gateway arrive as `127.0.0.1`.
   */
  readonly target: { readonly hostname: string; readonly port: number };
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

function sequence_add(sequence: number, amount: number) {
  return (sequence + amount) >>> 0;
}

function random_sequence() {
  return crypto.getRandomValues(new Uint32Array(1))[0]!;
}

interface ParsedTcpSegment {
  source_port: number;
  destination_port: number;
  sequence: number;
  acknowledgement: number;
  flags: number;
  window: number;
  payload: Uint8Array;
}

interface AckWaiter {
  acknowledgement: number;
  resolve(): void;
  reject(error: unknown): void;
  timeout: ReturnType<typeof setTimeout>;
}

interface WindowWaiter {
  resolve(): void;
  reject(error: unknown): void;
}

interface TcpFlow {
  readonly key: string;
  readonly guest: Attachment;
  readonly guest_port: number;
  readonly peer_ip: number;
  readonly peer_port: number;
  send_sequence: number;
  receive_sequence: number;
  established: boolean;
  local_ended: boolean;
  remote_ended: boolean;
  closed: boolean;
  ack_waiters: AckWaiter[];
  window_waiters: WindowWaiter[];
  receive_tail: Promise<void>;
  advertised_window: number;
  peer_window: number;
  handshake?: PromiseWithResolvers<TcpConnection>;
  handshake_timeout?: ReturnType<typeof setTimeout>;
  readable?: ReadableStreamDefaultController<Uint8Array>;
  writable?: WritableStreamDefaultController;
  activation?: Promise<void>;
  activation_waiter?: PromiseWithResolvers<void>;
  abort?: AbortController;
  receive_demand?: boolean;
  remove_external_abort?: () => void;
}

function tcp_key(guest_ip: number, guest_port: number, peer_ip: number, peer_port: number) {
  return `${guest_ip}:${guest_port}:${peer_ip}:${peer_port}`;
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

/** What TCP needs from the network that it runs on. */
interface TcpOptions {
  readonly attachments: ReadonlyMap<number, Attachment>;
  allocate_port(in_use: (port: number) => boolean): number;
  send_ip(
    destination_mac: MacAddress,
    source_ip: number,
    destination_ip: number,
    protocol: number,
    payload: Uint8Array,
  ): Promise<void>;
  connectTcp(session: TcpSession): void | PromiseLike<void>;
}

/** The host's side of every TCP connection on one network. */
export function tcp_endpoint({ attachments, allocate_port, send_ip, connectTcp }: TcpOptions) {
  const tcp_flows = new Map<string, TcpFlow>();
  // Outbound flows whose `connectTcp` callback is still running. A graceful
  // close removes the flow from `tcp_flows` while the callback may still be
  // flushing host resources, which detaching or closing must still reach.
  const tcp_sessions = new Set<TcpFlow>();

  function tcp_segment(
    source_ip: number,
    destination_ip: number,
    source_port: number,
    destination_port: number,
    sequence: number,
    acknowledgement: number,
    flags: number,
    payload = new Uint8Array(),
    window = TCP_RECEIVE_WINDOW,
  ) {
    const pseudo = new Bytes(TcpPseudoHeader.size);
    pseudo.alloc(TcpPseudoHeader).value = {
      source: source_ip,
      destination: destination_ip,
      zero: 0,
      protocol: IpProtocol.TCP,
      length: TcpHeader.size + payload.byteLength,
    };
    const segment = new Bytes(TcpHeader.size + payload.byteLength);
    const header = segment.alloc(TcpHeader);
    header.value = {
      source_port,
      destination_port,
      sequence,
      acknowledgement,
      data_offset: 5 << 4,
      flags,
      window,
      header_checksum: 0,
      urgent_pointer: 0,
    };
    segment.append(payload);
    header.value.header_checksum = checksum(pseudo.array, segment.array);
    return segment.array;
  }

  async function send_tcp(flow: TcpFlow, flags: number, payload = new Uint8Array()) {
    const window = tcp_receive_window(flow);
    const segment = tcp_segment(
      flow.peer_ip,
      flow.guest.ip,
      flow.peer_port,
      flow.guest_port,
      flow.send_sequence,
      flow.receive_sequence,
      flags,
      payload,
      window,
    );
    flow.advertised_window = window;
    await send_ip(flow.guest.mac_address, flow.peer_ip, flow.guest.ip, IpProtocol.TCP, segment);
  }

  function tcp_receive_window(flow: TcpFlow) {
    if (!flow.readable) return TCP_RECEIVE_WINDOW;
    if (flow.activation) return flow.receive_demand ? TCP_RECEIVE_WINDOW : 0;
    return Math.max(0, Math.min(TCP_RECEIVE_WINDOW, Math.floor(flow.readable.desiredSize ?? 0)));
  }

  function update_tcp_window(flow: TcpFlow) {
    flow.receive_tail = flow.receive_tail
      .then(async () => {
        if (!flow.closed && flow.established && tcp_receive_window(flow) > flow.advertised_window) {
          await send_tcp(flow, TcpFlag.ACK);
        }
      })
      .catch((error) => {
        abort_tcp_flow(flow, error);
      });
  }

  function wait_for_ack(flow: TcpFlow, acknowledgement: number) {
    return new Promise<void>((resolve, reject) => {
      const waiter: AckWaiter = {
        acknowledgement,
        resolve,
        reject,
        timeout: setTimeout(() => {
          const index = flow.ack_waiters.indexOf(waiter);
          if (index !== -1) flow.ack_waiters.splice(index, 1);
          reject(new Error("timed out waiting for guest TCP acknowledgement"));
        }, TCP_TIMEOUT_MS),
      };
      flow.ack_waiters.push(waiter);
    });
  }

  function acknowledge_waiters(flow: TcpFlow, acknowledgement: number) {
    for (let index = flow.ack_waiters.length - 1; index >= 0; index--) {
      const waiter = flow.ack_waiters[index]!;
      if (waiter.acknowledgement !== acknowledgement) continue;
      clearTimeout(waiter.timeout);
      flow.ack_waiters.splice(index, 1);
      waiter.resolve();
    }
  }

  function update_peer_window(flow: TcpFlow, window: number) {
    flow.peer_window = window;
    if (window === 0) return;
    for (const waiter of flow.window_waiters.splice(0)) waiter.resolve();
  }

  async function wait_for_peer_window(flow: TcpFlow) {
    while (!flow.closed && flow.peer_window === 0) {
      const waiter = Promise.withResolvers<void>();
      flow.window_waiters.push(waiter);
      await waiter.promise;
    }
    if (flow.closed || flow.local_ended) throw new Error("TCP connection is closed");
    return flow.peer_window;
  }

  async function send_tcp_data(flow: TcpFlow, data: Uint8Array) {
    for (let offset = 0; offset < data.byteLength;) {
      if (flow.closed || flow.local_ended) throw new Error("TCP connection is closed");
      const peer_window = await wait_for_peer_window(flow);
      const length = Math.min(TCP_MSS, peer_window, data.byteLength - offset);
      const payload = data.slice(offset, offset + length);
      const acknowledgement = sequence_add(flow.send_sequence, payload.byteLength);
      const acked = wait_for_ack(flow, acknowledgement);
      await send_tcp(flow, TcpFlag.ACK | TcpFlag.PSH, payload);
      flow.send_sequence = acknowledgement;
      await acked;
      offset += length;
    }
  }

  async function send_tcp_fin(flow: TcpFlow) {
    if (flow.closed || flow.local_ended) return;
    await wait_for_peer_window(flow);
    flow.local_ended = true;
    const acknowledgement = sequence_add(flow.send_sequence, 1);
    const acked = wait_for_ack(flow, acknowledgement);
    await send_tcp(flow, TcpFlag.ACK | TcpFlag.FIN);
    flow.send_sequence = acknowledgement;
    await acked;
    if (flow.remote_ended) close_tcp_flow(flow);
  }

  function close_tcp_flow(flow: TcpFlow, error?: unknown) {
    if (flow.closed) return;
    flow.closed = true;
    tcp_flows.delete(flow.key);
    if (flow.handshake_timeout !== undefined) clearTimeout(flow.handshake_timeout);
    for (const waiter of flow.ack_waiters) {
      clearTimeout(waiter.timeout);
      waiter.reject(error ?? new Error("TCP connection closed"));
    }
    flow.ack_waiters.length = 0;
    for (const waiter of flow.window_waiters) {
      waiter.reject(error ?? new Error("TCP connection closed"));
    }
    flow.window_waiters.length = 0;
    flow.remove_external_abort?.();
    flow.activation_waiter?.reject(error ?? new Error("TCP connection closed"));
    flow.activation_waiter = undefined;
    if (error !== undefined) {
      // A graceful close leaves the session's signal alone: its streams have
      // already ended, and aborting would destroy host resources mid-flush.
      flow.abort?.abort(error);
      try {
        flow.readable?.error(error);
      } catch {
        // The stream may already have been closed by the peer.
      }
      flow.writable?.error(error);
      flow.handshake?.reject(error);
    } else {
      try {
        flow.readable?.close();
      } catch {
        // The peer may already have closed the stream.
      }
    }
  }

  // A reset always reaches close_tcp_flow with an error: closing without one
  // is the graceful path, which leaves the session's signal alone.
  function abort_tcp_flow(flow: TcpFlow, error?: unknown) {
    if (flow.closed) return;
    void send_tcp(flow, TcpFlag.RST | TcpFlag.ACK).catch(() => {});
    close_tcp_flow(flow, error ?? new Error("TCP connection reset"));
  }

  // Resets the flows of `guest`, or of every guest, including sessions whose
  // flow closed gracefully but whose callback is still flushing.
  function abort_tcp_flows(error: Error, guest?: Attachment) {
    for (const flow of new Set([...tcp_flows.values(), ...tcp_sessions])) {
      if (guest && flow.guest !== guest) continue;
      abort_tcp_flow(flow, error);
      flow.abort?.abort(error);
    }
  }

  function expire_tcp_handshake(flow: TcpFlow, message: string) {
    flow.handshake_timeout = setTimeout(() => {
      abort_tcp_flow(flow, new Error(message));
    }, TCP_TIMEOUT_MS);
  }

  function establish_tcp_flow(flow: TcpFlow) {
    flow.established = true;
    flow.activation_waiter?.resolve();
    flow.activation_waiter = undefined;
    if (flow.handshake_timeout !== undefined) {
      clearTimeout(flow.handshake_timeout);
      flow.handshake_timeout = undefined;
    }
  }

  function host_tcp_connection(flow: TcpFlow, activate?: () => Promise<void>): TcpConnection {
    const readable = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          flow.readable = controller;
        },
        async pull() {
          flow.receive_demand = true;
          await activate?.();
          update_tcp_window(flow);
        },
        cancel(reason) {
          abort_tcp_flow(flow, reason);
        },
      },
      {
        highWaterMark: activate ? 0 : TCP_RECEIVE_WINDOW,
        size(chunk) {
          return chunk.byteLength;
        },
      },
    );
    const writable = new WritableStream<Uint8Array>({
      start(controller) {
        flow.writable = controller;
      },
      async write(chunk) {
        await activate?.();
        return send_tcp_data(flow, chunk);
      },
      async close() {
        await activate?.();
        return send_tcp_fin(flow);
      },
      abort(reason) {
        abort_tcp_flow(flow, reason);
      },
    });
    return {
      readable,
      writable,
      localAddr: { transport: "tcp", hostname: GATEWAY_ADDRESS, port: flow.peer_port },
      remoteAddr: { transport: "tcp", hostname: flow.guest.address, port: flow.guest_port },
      close() {
        abort_tcp_flow(flow);
      },
    };
  }

  function reject_outbound_tcp(flow: TcpFlow, error: unknown) {
    const rst = tcp_segment(
      flow.peer_ip,
      flow.guest.ip,
      flow.peer_port,
      flow.guest_port,
      0,
      flow.receive_sequence,
      TcpFlag.RST | TcpFlag.ACK,
    );
    void send_ip(flow.guest.mac_address, flow.peer_ip, flow.guest.ip, IpProtocol.TCP, rst);
    close_tcp_flow(flow, error ?? new Error("TCP connection rejected"));
  }

  function start_outbound_tcp(guest: Attachment, ip: ParsedIpPacket, segment: ParsedTcpSegment) {
    const key = tcp_key(ip.source, segment.source_port, ip.destination, segment.destination_port);
    if (tcp_flows.has(key)) return;
    const initial = random_sequence();
    const flow: TcpFlow = {
      key,
      guest,
      guest_port: segment.source_port,
      peer_ip: ip.destination,
      peer_port: segment.destination_port,
      send_sequence: initial,
      receive_sequence: sequence_add(segment.sequence, 1),
      established: false,
      local_ended: false,
      remote_ended: false,
      closed: false,
      ack_waiters: [],
      window_waiters: [],
      receive_tail: Promise.resolve(),
      advertised_window: TCP_RECEIVE_WINDOW,
      peer_window: segment.window,
    };
    tcp_flows.set(key, flow);
    tcp_sessions.add(flow);
    const abort = new AbortController();
    flow.abort = abort;
    expire_tcp_handshake(
      flow,
      `timed out connecting from ${guest.address}:${segment.source_port} to ${ipv4_string(ip.destination)}:${segment.destination_port}`,
    );
    const activate = () => {
      if (flow.activation) return flow.activation;
      flow.activation = (async () => {
        const waiter = Promise.withResolvers<void>();
        // Teardown can win while SYN-ACK is still being emitted. Mark the
        // waiter observed before that race; this task still awaits and reports
        // its rejection below when emission succeeds.
        void waiter.promise.catch(() => {});
        flow.activation_waiter = waiter;
        await send_tcp(flow, TcpFlag.SYN | TcpFlag.ACK);
        flow.send_sequence = sequence_add(flow.send_sequence, 1);
        await waiter.promise;
      })();
      return flow.activation;
    };
    const streams = host_tcp_connection(flow, activate);
    const session: TcpSession = {
      target: {
        hostname: ip.destination === GATEWAY_IP ? "127.0.0.1" : ipv4_string(ip.destination),
        port: segment.destination_port,
      },
      readable: streams.readable,
      writable: streams.writable,
      signal: abort.signal,
    };
    Promise.resolve()
      .then(() => connectTcp(session))
      .finally(() => tcp_sessions.delete(flow))
      .then(
        () => {
          if (flow.closed) return;
          if (!flow.activation) {
            reject_outbound_tcp(flow, new Error("TCP handler completed without using the session"));
            return;
          }
          void send_tcp_fin(flow).catch((error) => abort_tcp_flow(flow, error));
        },
        (error) => {
          if (flow.closed) return;
          if (flow.activation) abort_tcp_flow(flow, error);
          else reject_outbound_tcp(flow, error);
        },
      );
  }

  async function process_tcp(flow: TcpFlow, segment: ParsedTcpSegment) {
    if (flow.closed) return;
    if (segment.flags & TcpFlag.RST) {
      close_tcp_flow(flow, new Error("guest reset TCP connection"));
      return;
    }
    if (segment.flags & TcpFlag.ACK) {
      update_peer_window(flow, segment.window);
      acknowledge_waiters(flow, segment.acknowledgement);
    }

    if (!flow.established) {
      if (flow.handshake) {
        if (
          (segment.flags & (TcpFlag.SYN | TcpFlag.ACK)) !== (TcpFlag.SYN | TcpFlag.ACK) ||
          segment.acknowledgement !== flow.send_sequence
        )
          return;
        flow.receive_sequence = sequence_add(segment.sequence, 1);
        establish_tcp_flow(flow);
        await send_tcp(flow, TcpFlag.ACK);
        flow.handshake.resolve(host_tcp_connection(flow));
        flow.handshake = undefined;
        return;
      }
      if (segment.flags & TcpFlag.ACK && segment.acknowledgement === flow.send_sequence) {
        establish_tcp_flow(flow);
      }
      return;
    }

    const consumes = segment.payload.byteLength + (segment.flags & TcpFlag.FIN ? 1 : 0);
    if (consumes === 0) return;
    if (segment.sequence !== flow.receive_sequence) {
      await send_tcp(flow, TcpFlag.ACK);
      return;
    }

    if (segment.payload.byteLength > 0 && segment.payload.byteLength > tcp_receive_window(flow)) {
      await send_tcp(flow, TcpFlag.ACK);
      return;
    }

    if (segment.payload.byteLength > 0) {
      flow.readable?.enqueue(segment.payload.slice());
      flow.receive_demand = false;
      flow.receive_sequence = sequence_add(flow.receive_sequence, segment.payload.byteLength);
    }
    if (segment.flags & TcpFlag.FIN) {
      flow.receive_sequence = sequence_add(flow.receive_sequence, 1);
      flow.remote_ended = true;
      flow.readable?.close();
    }
    await send_tcp(flow, TcpFlag.ACK);
    if (flow.local_ended && flow.remote_ended && flow.ack_waiters.length === 0) {
      close_tcp_flow(flow);
    }
  }

  function receive_tcp(ip: ParsedIpPacket, source_mac: MacAddress) {
    const segment = parse_tcp(ip.payload);
    if (!segment) return;
    const guest = attachments.get(ip.source);
    if (!guest) return;
    // The latest frame is authoritative if a guest's NIC address changed.
    if (source_mac.some((byte, index) => byte !== guest.mac_address[index])) return;
    const key = tcp_key(ip.source, segment.source_port, ip.destination, segment.destination_port);
    const flow = tcp_flows.get(key);
    if (!flow) {
      if (segment.flags & TcpFlag.SYN && !(segment.flags & TcpFlag.ACK)) {
        start_outbound_tcp(guest, ip, segment);
      }
      return;
    }
    flow.receive_tail = flow.receive_tail
      .then(() => process_tcp(flow, segment))
      .catch((error) => {
        abort_tcp_flow(flow, error);
      });
  }

  function connect_tcp(options: TcpConnectOptions): Promise<TcpConnection> {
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
    const port = allocate_port((candidate) =>
      tcp_flows.has(tcp_key(guest.ip, options.port, GATEWAY_IP, candidate)),
    );
    const initial = random_sequence();
    const handshake = Promise.withResolvers<TcpConnection>();
    const key = tcp_key(guest.ip, options.port, GATEWAY_IP, port);
    const flow: TcpFlow = {
      key,
      guest,
      guest_port: options.port,
      peer_ip: GATEWAY_IP,
      peer_port: port,
      send_sequence: sequence_add(initial, 1),
      receive_sequence: 0,
      established: false,
      local_ended: false,
      remote_ended: false,
      closed: false,
      ack_waiters: [],
      window_waiters: [],
      receive_tail: Promise.resolve(),
      advertised_window: TCP_RECEIVE_WINDOW,
      peer_window: 0,
      handshake,
    };
    tcp_flows.set(key, flow);
    expire_tcp_handshake(flow, `timed out connecting to ${options.hostname}:${options.port}`);
    const syn = tcp_segment(GATEWAY_IP, guest.ip, port, options.port, initial, 0, TcpFlag.SYN);
    void send_ip(guest.mac_address, GATEWAY_IP, guest.ip, IpProtocol.TCP, syn).catch((error) => {
      close_tcp_flow(flow, error);
    });
    if (options.signal) {
      const abort = () => abort_tcp_flow(flow, options.signal!.reason);
      options.signal.addEventListener("abort", abort, { once: true });
      flow.remove_external_abort = () => options.signal!.removeEventListener("abort", abort);
      if (options.signal.aborted) abort();
    }
    return handshake.promise;
  }

  return { receive_tcp, connect_tcp, abort_tcp_flows };
}
