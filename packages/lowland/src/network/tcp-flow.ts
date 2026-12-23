// SPDX-License-Identifier: MIT

import { TcpRto } from "./tcp-rto.ts";
import type { TcpConnection } from "./types.ts";

const TCP_MSS = 1200;
const TCP_RECEIVE_WINDOW = 0xffff;
const TCP_TIMEOUT_MS = 30_000;
export const TcpFlag = { FIN: 0x01, SYN: 0x02, RST: 0x04, PSH: 0x08, ACK: 0x10 } as const;

function sequence_add(sequence: number, amount: number) {
  return (sequence + amount) >>> 0;
}

export interface TcpIncomingSegment {
  sequence: number;
  acknowledgement: number;
  flags: number;
  window: number;
  payload: Uint8Array;
}

export interface TcpOutgoingSegment {
  sequence: number;
  acknowledgement: number;
  flags: number;
  window: number;
  payload: Uint8Array;
}

type SendRequest =
  | { kind: "data"; data: Uint8Array; offset: number; done: PromiseWithResolvers<void> }
  | { kind: "fin"; done: PromiseWithResolvers<void> };

interface PendingSegment {
  sequence: number;
  acknowledgement: number;
  flags: number;
  payload: Uint8Array;
  request?: SendRequest;
  deadline: ReturnType<typeof setTimeout>;
  retry?: ReturnType<typeof setTimeout>;
  sent_at?: number;
  retransmitted: boolean;
}

export interface TcpFlowOptions {
  key: string;
  localAddr: TcpConnection["localAddr"];
  remoteAddr: TcpConnection["remoteAddr"];
  initialSendSequence: number;
  initialReceiveSequence: number;
  peerWindow: number;
  activeOpen: boolean;
  send(segment: TcpOutgoingSegment): Promise<void>;
  onClose(): void;
}

/** One owner for a TCP flow's mutable state. Event methods never await I/O. */
export class TcpFlow {
  readonly key: string;
  readonly signal: AbortSignal;
  private readonly options: TcpFlowOptions;
  private readonly abort_controller = new AbortController();
  private readonly rto = new TcpRto();
  private readonly send_queue: SendRequest[] = [];
  private send_sequence: number;
  private receive_sequence: number;
  private peer_window: number;
  private advertised_window = TCP_RECEIVE_WINDOW;
  private pending?: PendingSegment;
  private probe?: ReturnType<typeof setTimeout>;
  private probe_timeout?: ReturnType<typeof setTimeout>;
  private phase: "handshake" | "established" | "closed" = "handshake";
  private local_ended = false;
  private remote_ended = false;
  private fin_queued = false;
  private readable?: ReadableStreamDefaultController<Uint8Array>;
  private writable?: WritableStreamDefaultController;
  private connection_value?: TcpConnection;
  private handshake?: PromiseWithResolvers<TcpConnection>;
  private activation?: PromiseWithResolvers<void>;
  private handshake_timeout?: ReturnType<typeof setTimeout>;
  private remove_external_abort?: () => void;

  constructor(options: TcpFlowOptions) {
    this.options = options;
    this.key = options.key;
    this.send_sequence = options.initialSendSequence;
    this.receive_sequence = options.initialReceiveSequence;
    this.peer_window = options.peerWindow;
    this.signal = this.abort_controller.signal;
  }

  get closed() {
    return this.phase === "closed";
  }

  // Reserve space for data already in flight even between reads. Advertising
  // zero while a handler awaits a write prevents the peer from carrying its
  // ACK on the next request and stalls the handler until the delayed ACK.
  private receiveWindow() {
    if (!this.readable) return TCP_RECEIVE_WINDOW;
    const available =
      TCP_RECEIVE_WINDOW - this.readHighWaterMark() + (this.readable.desiredSize ?? 0);
    return Math.max(0, Math.min(TCP_RECEIVE_WINDOW, available));
  }

  // A zero high water mark prevents an automatic pull from answering the
  // SYN before the handler can refuse the connection.
  private readHighWaterMark() {
    return this.options.activeOpen ? TCP_RECEIVE_WINDOW : 0;
  }

  private transmit(
    flags: number,
    payload: Uint8Array = new Uint8Array(),
    sequence = this.send_sequence,
  ) {
    const window = this.receiveWindow();
    this.advertised_window = window;
    return this.options.send({
      sequence,
      acknowledgement: this.receive_sequence,
      flags,
      window,
      payload,
    });
  }

  private sendControl(flags: number) {
    void this.transmit(flags).catch((error) => this.abort(error));
  }

  private sendPending(pending: PendingSegment) {
    void this.transmit(pending.flags, pending.payload, pending.sequence).then(
      () => {
        if (this.pending !== pending) return;
        pending.sent_at ??= performance.now();
        pending.retry = setTimeout(() => this.retry(pending), this.rto.current);
      },
      (error) => this.abort(error),
    );
  }

  private startSegment(
    flags: number,
    payload: Uint8Array = new Uint8Array(),
    request?: SendRequest,
  ) {
    if (this.pending) throw new Error("TCP flow already has an outstanding segment");
    const sequence = this.send_sequence;
    const length = payload.byteLength + (flags & (TcpFlag.SYN | TcpFlag.FIN) ? 1 : 0);
    const acknowledgement = sequence_add(sequence, length);
    let pending!: PendingSegment;
    const deadline = setTimeout(() => this.ackTimeout(pending), TCP_TIMEOUT_MS);
    pending = {
      sequence,
      acknowledgement,
      flags,
      payload,
      request,
      deadline,
      retransmitted: false,
    };
    this.pending = pending;
    this.send_sequence = acknowledgement;
    this.sendPending(pending);
  }

  private retry(pending: PendingSegment) {
    if (this.pending !== pending || this.closed) return;
    pending.retry = undefined;
    pending.retransmitted = true;
    this.rto.backoff();
    this.sendPending(pending);
  }

  private ackTimeout(pending: PendingSegment) {
    if (this.pending === pending)
      this.abort(new Error("timed out waiting for TCP acknowledgement"));
  }

  private acknowledge(acknowledgement: number) {
    const pending = this.pending;
    if (!pending || pending.acknowledgement !== acknowledgement) return;
    this.pending = undefined;
    clearTimeout(pending.deadline);
    if (pending.retry !== undefined) clearTimeout(pending.retry);
    if (!pending.retransmitted && pending.sent_at !== undefined) {
      this.rto.sample(performance.now() - pending.sent_at);
    } else if (pending.retransmitted && pending.flags & TcpFlag.SYN) {
      this.rto.after_retransmitted_syn();
    }
    const request = pending.request;
    if (request && request.kind === "data" && request.offset === request.data.byteLength) {
      this.send_queue.shift();
      request.done.resolve();
    } else if (request && request.kind === "fin") {
      this.send_queue.shift();
      request.done.resolve();
    }
    if (this.local_ended && this.remote_ended && this.send_queue.length === 0) this.finish();
    else this.maybeSend();
  }

  // A window update carries no data, so the peer won't retransmit it.
  // As in Linux tcp_xmit_probe_skb, send an empty segment one byte behind
  // the next sequence. It elicits an ACK without consuming a queued byte.
  private probeWindow(delay: number) {
    const timer = setTimeout(() => {
      this.probe_timeout ??= setTimeout(
        () => this.abort(new Error("timed out probing the peer TCP window")),
        TCP_TIMEOUT_MS,
      );
      void this.transmit(TcpFlag.ACK, undefined, sequence_add(this.send_sequence, -1)).then(
        () => {
          if (this.probe === timer) this.probeWindow(Math.min(delay * 2, TCP_TIMEOUT_MS / 3));
        },
        (error) => this.abort(error),
      );
    }, delay);
    this.probe = timer;
  }

  private stopProbing() {
    clearTimeout(this.probe);
    this.probe = undefined;
    clearTimeout(this.probe_timeout);
    this.probe_timeout = undefined;
  }

  private updatePeerWindow(window: number) {
    // A peer that still responds may keep its window closed indefinitely.
    if (this.probe !== undefined) {
      if (window > 0) this.stopProbing();
      else {
        clearTimeout(this.probe_timeout);
        this.probe_timeout = undefined;
      }
    }
    this.peer_window = window;
    this.maybeSend();
  }

  private maybeSend() {
    if (this.phase !== "established" || this.pending) return;
    const request = this.send_queue[0];
    if (!request) return;
    if (request.kind === "data" && request.offset === request.data.byteLength) {
      this.send_queue.shift();
      request.done.resolve();
      this.maybeSend();
      return;
    }
    if (this.peer_window === 0) {
      if (this.probe === undefined) this.probeWindow(this.rto.current);
      return;
    }
    if (request.kind === "fin") {
      this.local_ended = true;
      this.startSegment(TcpFlag.ACK | TcpFlag.FIN, new Uint8Array(), request);
      return;
    }
    const length = Math.min(TCP_MSS, this.peer_window, request.data.byteLength - request.offset);
    const payload = request.data.slice(request.offset, request.offset + length);
    request.offset += length;
    this.startSegment(TcpFlag.ACK | TcpFlag.PSH, payload, request);
  }

  private establish() {
    this.phase = "established";
    if (this.handshake_timeout !== undefined) clearTimeout(this.handshake_timeout);
    this.handshake_timeout = undefined;
  }

  private expireHandshake(message: string) {
    this.handshake_timeout = setTimeout(() => this.abort(new Error(message)), TCP_TIMEOUT_MS);
  }

  startConnect(message: string) {
    // The streams must exist before the SYN: data or a FIN can follow the
    // SYN-ACK before the handshake promise's continuation runs.
    this.connection();
    this.handshake = Promise.withResolvers<TcpConnection>();
    this.expireHandshake(message);
    this.startSegment(TcpFlag.SYN);
    return this.handshake.promise;
  }

  startAccept(message: string) {
    this.expireHandshake(message);
  }

  activate() {
    if (this.options.activeOpen) return Promise.resolve();
    if (this.closed) return Promise.reject(new Error("TCP connection is closed"));
    if (this.activation) return this.activation.promise;
    this.activation = Promise.withResolvers<void>();
    // Teardown can reject activation before a stream callback observes it.
    void this.activation.promise.catch(() => {});
    this.startSegment(TcpFlag.SYN | TcpFlag.ACK);
    return this.activation.promise;
  }

  setExternalAbort(signal: AbortSignal) {
    const abort = () => this.abort(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    this.remove_external_abort = () => signal.removeEventListener("abort", abort);
    if (signal.aborted) abort();
  }

  write(data: Uint8Array) {
    if (this.closed || this.fin_queued)
      return Promise.reject(new Error("TCP connection is closed"));
    const done = Promise.withResolvers<void>();
    this.send_queue.push({ kind: "data", data: data.slice(), offset: 0, done });
    this.maybeSend();
    return done.promise;
  }

  end() {
    if (this.closed) return Promise.resolve();
    if (this.fin_queued) {
      const fin = this.send_queue.find((request) => request.kind === "fin");
      return fin?.done.promise ?? Promise.resolve();
    }
    if (this.local_ended) return Promise.resolve();
    this.fin_queued = true;
    const done = Promise.withResolvers<void>();
    this.send_queue.push({ kind: "fin", done });
    this.maybeSend();
    return done.promise;
  }

  handlerFinished() {
    if (this.closed) return;
    if (!this.activation) {
      this.rejectOutbound(new Error("TCP handler completed without using the session"));
      return;
    }
    void this.end().catch((error) => this.abort(error));
  }

  handlerFailed(error: unknown) {
    if (this.closed) return;
    if (this.activation) this.abort(error);
    else this.rejectOutbound(error);
  }

  private rejectOutbound(error: unknown) {
    void this.transmit(TcpFlag.RST | TcpFlag.ACK, new Uint8Array(), 0).catch(() => {});
    this.finish(error ?? new Error("TCP connection rejected"));
  }

  onPacket(segment: TcpIncomingSegment) {
    if (this.closed) return;
    if (segment.flags & TcpFlag.RST) {
      this.finish(new Error("peer reset TCP connection"));
      return;
    }
    if (this.phase === "handshake") {
      if (this.options.activeOpen) {
        if (
          (segment.flags & (TcpFlag.SYN | TcpFlag.ACK)) !== (TcpFlag.SYN | TcpFlag.ACK) ||
          segment.acknowledgement !== this.send_sequence
        )
          return;
        this.receive_sequence = sequence_add(segment.sequence, 1);
        this.peer_window = segment.window;
        this.establish();
        this.acknowledge(segment.acknowledgement);
        void this.transmit(TcpFlag.ACK).then(
          () => {
            if (this.closed) return;
            const handshake = this.handshake;
            this.handshake = undefined;
            handshake?.resolve(this.connection());
          },
          (error) => this.abort(error),
        );
      } else if (segment.flags & TcpFlag.ACK && segment.acknowledgement === this.send_sequence) {
        this.peer_window = segment.window;
        this.establish();
        this.acknowledge(segment.acknowledgement);
        this.activation?.resolve();
      }
      return;
    }
    if (segment.flags & TcpFlag.ACK) {
      this.updatePeerWindow(segment.window);
      this.acknowledge(segment.acknowledgement);
      if (this.closed) return;
    }
    if (segment.flags & TcpFlag.SYN) {
      this.sendControl(TcpFlag.ACK);
      return;
    }
    const consumes = segment.payload.byteLength + (segment.flags & TcpFlag.FIN ? 1 : 0);
    if (consumes === 0) {
      // Linux probes our receive window the same way.
      if (segment.sequence === sequence_add(this.receive_sequence, -1))
        this.sendControl(TcpFlag.ACK);
      return;
    }
    if (
      segment.sequence !== this.receive_sequence ||
      segment.payload.byteLength > this.receiveWindow()
    ) {
      this.sendControl(TcpFlag.ACK);
      return;
    }
    if (segment.payload.byteLength > 0) {
      this.readable?.enqueue(segment.payload.slice());
      this.receive_sequence = sequence_add(this.receive_sequence, segment.payload.byteLength);
    }
    if (segment.flags & TcpFlag.FIN) {
      this.receive_sequence = sequence_add(this.receive_sequence, 1);
      this.remote_ended = true;
      this.readable?.close();
    }
    void this.transmit(TcpFlag.ACK).then(
      () => {
        if (this.local_ended && this.remote_ended && !this.pending) this.finish();
      },
      (error) => this.abort(error),
    );
  }

  private onReadDemand() {
    const activate = this.options.activeOpen ? Promise.resolve() : this.activate();
    return activate.then(() => {
      // Regular ACKs already carry the current window. Batch standalone
      // updates so a slow reader doesn't send an extra ACK on every read.
      if (
        this.phase === "established" &&
        this.receiveWindow() - this.advertised_window >= TCP_RECEIVE_WINDOW / 2
      ) {
        this.sendControl(TcpFlag.ACK);
      }
    });
  }

  connection(): TcpConnection {
    if (this.connection_value) return this.connection_value;
    const readable = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          this.readable = controller;
        },
        pull: () => this.onReadDemand(),
        cancel: (reason) => this.abort(reason),
      },
      {
        highWaterMark: this.readHighWaterMark(),
        size(chunk) {
          return chunk.byteLength;
        },
      },
    );
    const writable = new WritableStream<Uint8Array>({
      start: (controller) => {
        this.writable = controller;
      },
      write: async (chunk) => {
        if (!this.options.activeOpen) await this.activate();
        return this.write(chunk);
      },
      close: async () => {
        if (!this.options.activeOpen) await this.activate();
        return this.end();
      },
      abort: (reason) => this.abort(reason),
    });
    this.connection_value = {
      readable,
      writable,
      localAddr: this.options.localAddr,
      remoteAddr: this.options.remoteAddr,
      close: () => this.abort(),
    };
    return this.connection_value;
  }

  /** Resets the flow: sends RST and errors its streams. */
  abort(error?: unknown) {
    if (this.closed) return;
    void this.transmit(TcpFlag.RST | TcpFlag.ACK).catch(() => {});
    // A reset always finishes with an error: finishing without one is the
    // graceful path, which leaves the session's signal alone.
    this.finish(error ?? new Error("TCP connection reset"));
  }

  /**
   * Resets the flow and aborts its session signal, even after a graceful
   * close, so a session handler still flushing resources is released when
   * the peer leaves or the host closes.
   */
  detach(error: Error) {
    this.abort(error);
    this.abort_controller.abort(error);
  }

  private finish(error?: unknown) {
    if (this.closed) return;
    this.phase = "closed";
    this.stopProbing();
    this.options.onClose();
    if (this.handshake_timeout !== undefined) clearTimeout(this.handshake_timeout);
    const failure = error ?? new Error("TCP connection closed");
    const pending = this.pending;
    this.pending = undefined;
    if (pending) {
      clearTimeout(pending.deadline);
      if (pending.retry !== undefined) clearTimeout(pending.retry);
    }
    for (const request of this.send_queue.splice(0)) request.done.reject(failure);
    this.remove_external_abort?.();
    this.activation?.reject(failure);
    this.handshake?.reject(failure);
    this.handshake = undefined;
    if (error !== undefined) {
      // A graceful close leaves the session's signal alone: its streams have
      // already ended, and aborting would destroy resources mid-flush.
      this.abort_controller.abort(error);
      try {
        this.readable?.error(error);
      } catch {
        /* Already closed. */
      }
      this.writable?.error(error);
    } else {
      try {
        this.readable?.close();
      } catch {
        /* Already closed. */
      }
    }
  }
}
