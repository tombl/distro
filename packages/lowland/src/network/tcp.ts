import { Bytes, Struct, U16BE, U32BE, U8 } from "../bytes/index.ts";
import type { MacAddress } from "../devices/net.ts";
import {
  checksum,
  IpProtocol,
  ipv4_number,
  ipv4_string,
  valid_port,
  type LinkPeer,
  type NetworkAddress,
  type ParsedIpPacket,
} from "./ip.ts";

/** The most data in one segment: an Ethernet frame without the IPv4 and TCP headers. */
const TCP_MSS = 1460;
/** What a guest takes that does not say, by RFC 9293. */
const TCP_DEFAULT_MSS = 536;
/** Linux sends no less than this either, whatever the other side asks for. */
const TCP_MIN_MSS = 48;
const TCP_RECEIVE_WINDOW = 0xffff;
const TCP_TIMEOUT_MS = 30_000;
// Linux may hold an acknowledgement back for 200 ms, so wait a little longer.
const TCP_RETRY_MS = 300;
const TCP_MAX_RETRY_MS = 10_000;
/** A guest that leaves this many segments in a row unanswered, for about 30 s, is gone. */
const TCP_RETRIES = 7;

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
   * connecting. Connections to the gateway arrive as `127.0.0.1`,
   * except those for DNS, which `resolveDns` answers.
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
  /** The most data the guest takes in one segment. Only a SYN says. */
  mss: number;
  payload: Uint8Array;
}

interface TcpFlow {
  readonly key: string;
  /** Where the guest's segments come from. Others can't add to the flow. */
  readonly link: LinkPeer;
  readonly guest_ip: number;
  readonly guest_port: number;
  readonly peer_ip: number;
  readonly peer_port: number;
  /** `open` once each side has acknowledged the other's SYN. */
  state: "opening" | "open" | "closed";
  /** Why the flow closed, unless both sides ended it. */
  error?: unknown;
  /** The host has sent its FIN. */
  local_ended: boolean;
  /** The guest has sent its FIN. */
  remote_ended: boolean;
  /** The next byte to send. */
  send_sequence: number;
  /** The first byte that the guest has not acknowledged. */
  acknowledged: number;
  /** The next byte to receive. */
  receive_sequence: number;
  /** The room for data from the guest, as the guest was last told. */
  advertised_window: number;
  /** The guest's room for data, as it last said. */
  peer_window: number;
  /** The most data in one segment to the guest. */
  mss: number;
  /** How much may be on its way to the guest, whatever its room. */
  congestion_window: number;
  /** Up to here, `congestion_window` grows with every acknowledgement; then slowly. */
  slow_start_threshold: number;
  /** Segments sent since the guest last gave an answer that counts. */
  unanswered: number;
  /** Everything that needs an acknowledgement, one after the other. */
  sending: Promise<void>;
  /** Checks whether the segment in `sending` is done. */
  wake?: () => void;
  handshake_timeout?: ReturnType<typeof setTimeout>;
  readable?: ReadableStreamDefaultController<Uint8Array>;
  writable?: WritableStreamDefaultController;
  activation?: Promise<void>;
  abort?: AbortController;
  remove_external_abort?: () => void;
}

function tcp_key(guest_ip: number, guest_port: number, peer_ip: number, peer_port: number) {
  return `${guest_ip}:${guest_port}:${peer_ip}:${peer_port}`;
}

function parse_mss(options: Uint8Array) {
  for (let offset = 0; offset < options.byteLength;) {
    const kind = options[offset];
    if (kind === 0) break;
    if (kind === 2 && offset + 4 <= options.byteLength) {
      const mss = (options[offset + 2]! << 8) | options[offset + 3]!;
      return Math.min(Math.max(mss, TCP_MIN_MSS), TCP_MSS);
    }
    // Only padding has no length. A length of 0 would not get past the option.
    offset += kind === 1 ? 1 : Math.max(options[offset + 1] ?? 0, 2);
  }
  return TCP_DEFAULT_MSS;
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
    mss: parse_mss(payload.subarray(TcpHeader.size, header_length)),
    payload: payload.subarray(header_length),
  };
}

/** How a connection starts to send, by RFC 6928 and RFC 5681. */
function congestion_control(mss: number) {
  return { mss, congestion_window: 10 * mss, slow_start_threshold: Infinity };
}

/** Handles one TCP connection that a guest opens. */
export type TcpHandler = (session: TcpSession) => void | PromiseLike<void>;

/** What TCP needs from the host that it runs on. */
interface TcpOptions {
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
  connectTcp: TcpHandler;
}

/** The host's side of every TCP connection on one network. */
export function tcp_endpoint({
  ip: host_ip,
  allocate_port,
  resolve,
  send_ip,
  connectTcp,
}: TcpOptions) {
  const tcp_flows = new Map<string, TcpFlow>();
  const tcp_handlers = new Map<number, TcpHandler>();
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
    payload: Uint8Array = new Uint8Array(),
    window = TCP_RECEIVE_WINDOW,
  ) {
    // Without this option, the guest sends no more than 536 bytes at a time.
    const options = Uint8Array.from(
      flags & TcpFlag.SYN ? [2, 4, TCP_MSS >>> 8, TCP_MSS & 0xff] : [],
    );
    const header_length = TcpHeader.size + options.byteLength;
    const pseudo = new Bytes(TcpPseudoHeader.size);
    pseudo.alloc(TcpPseudoHeader).value = {
      source: source_ip,
      destination: destination_ip,
      zero: 0,
      protocol: IpProtocol.TCP,
      length: header_length + payload.byteLength,
    };
    const segment = new Bytes(header_length + payload.byteLength);
    const header = segment.alloc(TcpHeader);
    header.value = {
      source_port,
      destination_port,
      sequence,
      acknowledgement,
      data_offset: (header_length / 4) << 4,
      flags,
      window,
      header_checksum: 0,
      urgent_pointer: 0,
    };
    segment.append(options);
    segment.append(payload);
    header.value.header_checksum = checksum(pseudo.array, segment.array);
    return segment.array;
  }

  function send_tcp(
    flow: TcpFlow,
    flags: number,
    payload: Uint8Array = new Uint8Array(),
    sequence = flow.send_sequence,
  ) {
    const window = tcp_receive_window(flow);
    const segment = tcp_segment(
      flow.peer_ip,
      flow.guest_ip,
      flow.peer_port,
      flow.guest_port,
      sequence,
      flow.receive_sequence,
      flags,
      payload,
      window,
    );
    flow.advertised_window = window;
    void send_ip(flow.link.mac, flow.peer_ip, flow.guest_ip, IpProtocol.TCP, segment).catch(
      (error) => close_tcp_flow(flow, error),
    );
  }

  // The stream's high water mark is 0, so its desired size is minus what it
  // holds. The window closes only as data arrives, never over data on its way.
  function tcp_receive_window(flow: TcpFlow) {
    return TCP_RECEIVE_WINDOW + (flow.readable?.desiredSize ?? 0);
  }

  /**
   * Calls `send` until an acknowledgement makes `done` true, with longer and
   * longer pauses. This is how both a lost segment and a lost answer to it are
   * made up for.
   */
  async function send_until(flow: TcpFlow, done: () => boolean, send: () => void) {
    for (let pause = TCP_RETRY_MS; !done(); pause = Math.min(2 * pause, TCP_MAX_RETRY_MS)) {
      if (flow.unanswered++ === TCP_RETRIES) {
        abort_tcp_flow(
          flow,
          new Error(`${ipv4_string(flow.guest_ip)}:${flow.guest_port} does not answer`),
        );
      }
      if (flow.state === "closed") throw flow.error;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, pause);
        flow.wake = () => {
          if (flow.state !== "closed" && !done()) return;
          clearTimeout(timer);
          resolve();
        };
        send();
      });
    }
  }

  /** Sends a SYN or a FIN, and waits until the guest has acknowledged it. */
  async function deliver(flow: TcpFlow, flags: number) {
    const start = flow.send_sequence;
    // Either counts as one byte.
    const end = sequence_add(start, 1);
    flow.send_sequence = end;
    await send_until(
      flow,
      () => flow.acknowledged === end,
      () => send_tcp(flow, flags, undefined, start),
    );
  }

  /** Waits until the guest has room. It answers an old sequence number with its window. */
  function wait_for_peer_window(flow: TcpFlow) {
    return send_until(
      flow,
      () => flow.peer_window > 0,
      () => send_tcp(flow, TcpFlag.ACK, undefined, sequence_add(flow.acknowledged, -1)),
    );
  }

  /** Starts `send` when everything before it is acknowledged. */
  function send_next(flow: TcpFlow, send: () => Promise<void>) {
    return (flow.sending = flow.sending.then(send));
  }

  /**
   * Sends `data`, and waits until the guest has acknowledged all of it. Many
   * segments can be on their way at once: as much as the guest has room for,
   * and no more than the congestion window, which a lost segment makes small.
   */
  async function send_tcp_data(flow: TcpFlow, data: Uint8Array) {
    if (flow.local_ended) throw new Error("TCP connection is closed");
    const start = flow.send_sequence;
    const acknowledged = () => (flow.acknowledged - start) >>> 0;
    // Both count from the start of `data`.
    let offset = 0;
    let sent = 0;
    while (offset < data.byteLength) {
      await wait_for_peer_window(flow);
      const window = flow.peer_window;
      let timed_out = false;
      await send_until(
        flow,
        () => acknowledged() > offset || flow.peer_window > window,
        () => {
          if (timed_out) {
            // The guest keeps what came after a gap, so its next answer may
            // skip most of this.
            flow.slow_start_threshold = Math.max((sent - offset) / 2, 2 * flow.mss);
            flow.congestion_window = flow.mss;
            sent = offset;
          }
          timed_out = true;
          const room = offset + Math.min(flow.congestion_window, flow.peer_window);
          const end = Math.min(room, data.byteLength);
          while (sent < end) {
            const payload = data.subarray(sent, Math.min(sent + flow.mss, end));
            const next = sent + payload.byteLength;
            // Rather than a small segment now, send a full one after the next answer.
            if (payload.byteLength < flow.mss && next < data.byteLength && sent > offset) break;
            const sequence = sequence_add(start, sent);
            sent = next;
            if (sent > (flow.send_sequence - start) >>> 0) {
              flow.send_sequence = sequence_add(start, sent);
            }
            send_tcp(flow, TcpFlag.ACK | TcpFlag.PSH, payload, sequence);
          }
        },
      );
      const progress = acknowledged() - offset;
      offset += progress;
      sent = Math.max(sent, offset);
      if (progress > 0) {
        flow.congestion_window +=
          flow.congestion_window < flow.slow_start_threshold
            ? Math.min(progress, flow.mss)
            : flow.mss ** 2 / flow.congestion_window;
      }
    }
  }

  async function send_tcp_fin(flow: TcpFlow) {
    if (flow.local_ended) return;
    await wait_for_peer_window(flow);
    flow.local_ended = true;
    await deliver(flow, TcpFlag.ACK | TcpFlag.FIN);
    if (flow.remote_ended) close_tcp_flow(flow);
  }

  function close_tcp_flow(flow: TcpFlow, error?: unknown) {
    if (flow.state === "closed") return;
    flow.state = "closed";
    flow.error = error;
    tcp_flows.delete(flow.key);
    clearTimeout(flow.handshake_timeout);
    flow.remove_external_abort?.();
    flow.wake?.();
    // A graceful close leaves the session's signal alone: its streams have
    // already ended, and aborting would destroy host resources mid-flush.
    if (error === undefined) return;
    flow.abort?.abort(error);
    // After the guest's FIN, all that it sent is here to be read.
    if (!flow.remote_ended) flow.readable?.error(error);
    flow.writable?.error(error);
  }

  // A reset always reaches close_tcp_flow with an error: closing without one
  // is the graceful path, which leaves the session's signal alone.
  function abort_tcp_flow(flow: TcpFlow, error?: unknown) {
    if (flow.state === "closed") return;
    send_tcp(flow, TcpFlag.RST | TcpFlag.ACK);
    close_tcp_flow(flow, error ?? new Error("TCP connection reset"));
  }

  // Resets the flows from `port`, including sessions whose flow closed
  // gracefully but whose callback is still flushing.
  function abort_tcp_flows(port: AbortSignal) {
    const error = port.reason;
    for (const flow of new Set([...tcp_flows.values(), ...tcp_sessions])) {
      if (flow.link.port !== port) continue;
      abort_tcp_flow(flow, error);
      flow.abort?.abort(error);
    }
  }

  function host_tcp_connection(flow: TcpFlow, activate?: () => Promise<void>): TcpConnection {
    const readable = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          flow.readable = controller;
        },
        async pull() {
          await activate?.();
          if (flow.state === "open" && tcp_receive_window(flow) > flow.advertised_window) {
            send_tcp(flow, TcpFlag.ACK);
          }
        },
        cancel(reason) {
          abort_tcp_flow(flow, reason);
        },
      },
      {
        // Only a read may start the handshake, not a wish to fill the queue.
        highWaterMark: 0,
        size(chunk) {
          return chunk.byteLength;
        },
      },
    );
    const writable = new WritableStream<Uint8Array>({
      start(controller) {
        flow.writable = controller;
        const { signal } = controller;
        // Unlike `abort()`, this does not wait for a write that is still going on.
        signal.addEventListener("abort", () => {
          // The stream is ending already, and `abort()` would reject if this failed it too.
          flow.writable = undefined;
          abort_tcp_flow(flow, signal.reason);
        });
      },
      async write(chunk) {
        await activate?.();
        return send_next(flow, () => send_tcp_data(flow, chunk));
      },
      async close() {
        await activate?.();
        return send_next(flow, () => send_tcp_fin(flow));
      },
    });
    return {
      readable,
      writable,
      localAddr: { transport: "tcp", hostname: ipv4_string(host_ip), port: flow.peer_port },
      remoteAddr: { transport: "tcp", hostname: ipv4_string(flow.guest_ip), port: flow.guest_port },
      close() {
        abort_tcp_flow(flow);
      },
    };
  }

  function start_outbound_tcp(ip: ParsedIpPacket, segment: ParsedTcpSegment) {
    const key = tcp_key(ip.source, segment.source_port, ip.destination, segment.destination_port);
    const initial = random_sequence();
    const flow: TcpFlow = {
      key,
      link: ip.peer,
      guest_ip: ip.source,
      guest_port: segment.source_port,
      peer_ip: ip.destination,
      peer_port: segment.destination_port,
      state: "opening",
      local_ended: false,
      remote_ended: false,
      send_sequence: initial,
      acknowledged: initial,
      receive_sequence: sequence_add(segment.sequence, 1),
      unanswered: 0,
      sending: Promise.resolve(),
      advertised_window: TCP_RECEIVE_WINDOW,
      peer_window: segment.window,
      ...congestion_control(segment.mss),
    };
    tcp_flows.set(key, flow);
    tcp_sessions.add(flow);
    const abort = new AbortController();
    flow.abort = abort;
    flow.handshake_timeout = setTimeout(() => {
      const from = `${ipv4_string(flow.guest_ip)}:${flow.guest_port}`;
      const to = `${ipv4_string(flow.peer_ip)}:${flow.peer_port}`;
      abort_tcp_flow(flow, new Error(`timed out connecting from ${from} to ${to}`));
    }, TCP_TIMEOUT_MS);
    const activate = () =>
      (flow.activation ??= send_next(flow, () => deliver(flow, TcpFlag.SYN | TcpFlag.ACK)));
    const streams = host_tcp_connection(flow, activate);
    const session: TcpSession = {
      target: {
        hostname: ipv4_string(ip.destination),
        port: segment.destination_port,
      },
      readable: streams.readable,
      writable: streams.writable,
      signal: abort.signal,
    };
    const listener = ip.destination === host_ip && tcp_handlers.get(segment.destination_port);
    const handler = listener || connectTcp;
    Promise.resolve()
      .then(() => handler(session))
      .finally(() => tcp_sessions.delete(flow))
      .then(
        () => {
          if (flow.state === "closed") return;
          if (flow.activation) send_next(flow, () => send_tcp_fin(flow)).catch(() => {});
          else abort_tcp_flow(flow, new Error("TCP handler completed without using the session"));
        },
        (error) => abort_tcp_flow(flow, error),
      );
  }

  function process_tcp(flow: TcpFlow, segment: ParsedTcpSegment) {
    if (segment.flags & TcpFlag.RST) {
      close_tcp_flow(flow, new Error("guest reset TCP connection"));
      return;
    }
    if (flow.state === "opening") {
      // A SYN that the guest repeats acknowledges nothing, and is answered by
      // sending the host's SYN again.
      if (!(segment.flags & TcpFlag.ACK)) return;
      if (segment.acknowledgement !== flow.send_sequence) {
        // The guest still has an old connection on these ports. Without it, the
        // next SYN starts the new one.
        send_tcp(flow, TcpFlag.RST, undefined, segment.acknowledgement);
        return;
      }
      if (segment.flags & TcpFlag.SYN) {
        flow.receive_sequence = sequence_add(segment.sequence, 1);
        Object.assign(flow, congestion_control(segment.mss));
      }
      flow.state = "open";
      clearTimeout(flow.handshake_timeout);
    }
    flow.unanswered = 0;
    const unacknowledged = (flow.send_sequence - segment.acknowledgement) >>> 0;
    if (
      segment.flags & TcpFlag.ACK &&
      unacknowledged <= (flow.send_sequence - flow.acknowledged) >>> 0
    ) {
      flow.acknowledged = segment.acknowledgement;
      flow.peer_window = segment.window;
      flow.wake?.();
    }

    // Linux sends an old sequence number to ask for an answer: in a keepalive,
    // to learn whether a closed window is open again, and when it has not seen
    // the answer to a SYN, a FIN or data.
    if (
      segment.sequence !== flow.receive_sequence ||
      segment.payload.byteLength > tcp_receive_window(flow)
    ) {
      send_tcp(flow, TcpFlag.ACK);
      return;
    }
    // Only an acknowledgement, or something after the guest's FIN.
    const empty = segment.payload.byteLength === 0 && !(segment.flags & TcpFlag.FIN);
    if (empty || flow.remote_ended) return;

    if (segment.payload.byteLength > 0) {
      flow.readable?.enqueue(segment.payload.slice());
      flow.receive_sequence = sequence_add(flow.receive_sequence, segment.payload.byteLength);
    }
    if (segment.flags & TcpFlag.FIN) {
      flow.receive_sequence = sequence_add(flow.receive_sequence, 1);
      flow.remote_ended = true;
      flow.readable?.close();
    }
    send_tcp(flow, TcpFlag.ACK);
    if (flow.local_ended && flow.remote_ended && flow.acknowledged === flow.send_sequence) {
      close_tcp_flow(flow);
    }
  }

  function receive_tcp(ip: ParsedIpPacket) {
    const segment = parse_tcp(ip.payload);
    if (!segment) return;
    const key = tcp_key(ip.source, segment.source_port, ip.destination, segment.destination_port);
    const flow = tcp_flows.get(key);
    if (flow) {
      if (flow.link.port !== ip.peer.port) return;
      process_tcp(flow, segment);
    } else if (segment.flags & TcpFlag.SYN && !(segment.flags & TcpFlag.ACK)) {
      start_outbound_tcp(ip, segment);
    } else if (!(segment.flags & TcpFlag.RST)) {
      // The guest does not know yet that this connection is gone.
      const reset = tcp_segment(
        ip.destination,
        ip.source,
        segment.destination_port,
        segment.source_port,
        segment.acknowledgement,
        0,
        TcpFlag.RST,
      );
      void send_ip(ip.peer.mac, ip.destination, ip.source, IpProtocol.TCP, reset).catch(() => {});
    }
  }

  /** Has `handler` take every connection to the host's own `port`. */
  function listen_tcp(port: number, handler: TcpHandler) {
    tcp_handlers.set(port, handler);
  }

  /** Aborts the connection, pending or not, when `signal` aborts. */
  async function connect_tcp(
    options: TcpConnectOptions,
    signal: AbortSignal,
  ): Promise<TcpConnection> {
    if (!valid_port(options.port)) throw new TypeError("invalid TCP port");
    const guest_ip = ipv4_number(options.hostname);
    const deadline = performance.now() + TCP_TIMEOUT_MS;
    const link = await resolve(guest_ip, signal);
    signal.throwIfAborted();
    const port = allocate_port((candidate) =>
      tcp_flows.has(tcp_key(guest_ip, options.port, host_ip, candidate)),
    );
    const initial = random_sequence();
    const key = tcp_key(guest_ip, options.port, host_ip, port);
    const flow: TcpFlow = {
      key,
      link,
      guest_ip,
      guest_port: options.port,
      peer_ip: host_ip,
      peer_port: port,
      state: "opening",
      local_ended: false,
      remote_ended: false,
      send_sequence: initial,
      acknowledged: initial,
      receive_sequence: 0,
      unanswered: 0,
      sending: Promise.resolve(),
      advertised_window: TCP_RECEIVE_WINDOW,
      peer_window: 0,
      ...congestion_control(TCP_DEFAULT_MSS),
    };
    tcp_flows.set(key, flow);
    // Finding the guest took some of the time that it has to accept.
    flow.handshake_timeout = setTimeout(() => {
      abort_tcp_flow(flow, new Error(`${options.hostname}:${options.port} does not answer`));
    }, deadline - performance.now());
    const abort = () => abort_tcp_flow(flow, signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    flow.remove_external_abort = () => signal.removeEventListener("abort", abort);
    // The streams come first: the guest may send as soon as it is connected.
    const connection = host_tcp_connection(flow);
    await send_next(flow, () => deliver(flow, TcpFlag.SYN));
    return connection;
  }

  return { receive_tcp, listen_tcp, connect_tcp, abort_tcp_flows };
}
