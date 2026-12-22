// Guest transport: how bytes travel. What they mean lives in
// syscalls.ts and agent.c.
//
// A session is one pinned vsock connection to the session port plus a pool
// of request lanes. A lane carries strictly serial request/reply exchanges:
// whoever holds it writes one request and reads its reply, so there are no
// frame lengths, request ids, or reply demultiplexing anywhere — message
// sizes are fully determined by the request itself. Concurrency is simply
// the number of lanes in flight.
//
// The session connection reports readiness. The agent waits on it alongside
// the lane listener and epoll fd, so closing it always ends the session even
// if every lane is blocked.

import type { VsockConnection, VsockDevice } from "../machine/virtio/vsock.ts";
import { GuestPoller } from "./poller.ts";
import { ProtocolError } from "./abi.ts";
import { U32LE, U64LE } from "../bytes/index.ts";

// A spare lane keeps a guest thread and its JS worker alive. Reuse a small
// burst of them across successive commands, then keep one for serial work.
// Only idle lanes are bounded: a blocked call may need another to unblock it.
const MAX_SPARES = 7;
const IDLE_MS = 120;
const SESSION_PORT = 1024;
const LANE_PORT = 1025;
const HELLO = new TextEncoder().encode("lowland\n");

/** One strictly serial request/reply channel. Only ever held by one
 *  exchange at a time; see {@link GuestSession.exchange}. */
export interface Lane {
  write(bytes: Uint8Array): Promise<void>;
  /** Read exactly `length` bytes; a short read means the peer vanished
   *  mid-message, which is a wire violation. */
  read(length: number): Promise<Uint8Array>;
}

class VsockLane implements Lane {
  readonly conn: VsockConnection;
  expiry?: ReturnType<typeof setTimeout>;

  constructor(conn: VsockConnection) {
    this.conn = conn;
  }

  write(bytes: Uint8Array): Promise<void> {
    return this.conn.write(bytes);
  }

  async read(length: number): Promise<Uint8Array> {
    const bytes = await this.conn.readExactly(length);
    if (bytes.byteLength !== length) {
      throw new ProtocolError("guest connection closed mid-message");
    }
    return bytes;
  }
}

async function handshake(conn: VsockConnection): Promise<void> {
  await conn.write(HELLO);
  const echo = await conn.readExactly(HELLO.length);
  if (echo.length !== HELLO.length || !HELLO.every((byte, i) => echo[i] === byte)) {
    throw new ProtocolError(
      "guest handshake failed, check that the agent matches the host library",
    );
  }
}

export class GuestSession {
  readonly epoll: number;
  #device: VsockDevice;
  #session: VsockConnection;
  #dead: Error | null = null;

  #idle?: VsockLane;
  #spares = new Set<VsockLane>();
  readonly poller = new GuestPoller(this);
  readonly #abort = new AbortController();
  readonly #lanes = new Set<VsockLane>();
  #opening = false;
  #waiters: { resolve: (lane: VsockLane) => void; reject: (error: Error) => void }[] = [];

  private constructor(device: VsockDevice, session: VsockConnection, epoll: number) {
    this.epoll = epoll;
    this.#device = device;
    this.#session = session;
    void this.#watch();
  }

  /** One connect + handshake attempt on the session port; the caller owns
   *  any readiness retry loop. */
  static async connect(
    device: VsockDevice,
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<GuestSession> {
    const conn = await device.connect(SESSION_PORT, options);
    const abort = () => conn.close();
    options.signal?.addEventListener("abort", abort, { once: true });
    try {
      options.signal?.throwIfAborted();
      await handshake(conn);
      const descriptor = await conn.readExactly(4);
      options.signal?.throwIfAborted();
      if (descriptor.length !== 4) throw new ProtocolError("missing session epoll descriptor");
      return new GuestSession(
        device,
        conn,
        U32LE.get(new DataView(descriptor.buffer, descriptor.byteOffset), 0),
      );
    } catch (error) {
      conn.close();
      throw error;
    } finally {
      options.signal?.removeEventListener("abort", abort);
    }
  }

  // The agent may batch several events into one send, or split a record
  // across writes. A complete record is an event mask and a registration token.
  async #watch(): Promise<void> {
    try {
      while (!this.#dead) {
        const record = await this.#session.readExactly(12);
        if (!record.length) throw new Error("guest session closed");
        if (record.length !== 12) throw new ProtocolError("truncated guest readiness event");
        const view = new DataView(record.buffer, record.byteOffset);
        this.poller.dispatch(Number(U64LE.get(view, 4)), U32LE.get(view, 0));
      }
    } catch (error) {
      this.#die(error instanceof Error ? error : new Error(String(error)));
    }
  }

  #die(error: Error): void {
    if (this.#dead) return;
    this.#dead = error;
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const waiter of waiters) waiter.reject(error);
    this.poller.close(error);
    this.#abort.abort(error);
    this.#session.close();
    for (const lane of this.#lanes) {
      clearTimeout(lane.expiry);
      lane.conn.close();
    }
    this.#lanes.clear();
    this.#idle = undefined;
    this.#spares.clear();
  }

  async #acquire(): Promise<VsockLane> {
    if (this.#dead) throw this.#dead;
    // Use the retained lane first, so steady serial traffic doesn't keep
    // resetting the expiry of a spare after a burst.
    if (this.#idle) {
      const lane = this.#idle;
      this.#idle = undefined;
      return lane;
    }
    for (const lane of this.#spares) {
      this.#spares.delete(lane);
      clearTimeout(lane.expiry);
      lane.expiry = undefined;
      return lane;
    }
    const waiter = Promise.withResolvers<VsockLane>();
    this.#waiters.push(waiter);
    if (!this.#opening) void this.#grow();
    return waiter.promise;
  }

  // Grow one lane at a time. A burst of short syscalls can reuse the first
  // lanes while a new one opens. A genuinely blocked call never prevents
  // another from running (in particular, the call that unblocks it).
  async #grow() {
    this.#opening = true;
    while (this.#waiters.length) {
      let lane: VsockLane | undefined;
      try {
        const conn = await this.#device.connect(LANE_PORT, { signal: this.#abort.signal });
        lane = new VsockLane(conn);
        if (this.#dead) throw this.#dead;
        this.#lanes.add(lane);
        await handshake(conn);
        if (!this.#dead) this.#release(lane);
      } catch (error) {
        if (lane) {
          this.#lanes.delete(lane);
          lane.conn.close();
        }
        this.#waiters.shift()?.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }
    this.#opening = false;
  }

  #release(lane: VsockLane): void {
    if (this.#dead) return;
    const waiter = this.#waiters.shift();
    if (waiter) return waiter.resolve(lane);
    if (!this.#idle) {
      this.#idle = lane;
    } else if (this.#spares.size < MAX_SPARES) {
      this.#spares.add(lane);
      lane.expiry = setTimeout(() => {
        this.#spares.delete(lane);
        this.#lanes.delete(lane);
        lane.conn.close();
      }, IDLE_MS);
    } else {
      this.#lanes.delete(lane);
      lane.conn.close();
    }
  }

  /** Run one request/reply exchange on a pooled lane. `fn` must write one
   *  request and read its complete reply. Any exception from `fn` is a wire
   *  violation (semantic errors travel as errno in replies, not exceptions)
   *  and poisons the whole session. */
  async exchange<T>(fn: (lane: Lane) => Promise<T>): Promise<T> {
    const lane = await this.#acquire();
    try {
      const result = await fn(lane);
      this.#release(lane);
      return result;
    } catch (error) {
      this.#die(error instanceof Error ? error : new ProtocolError(String(error)));
      throw error;
    }
  }

  /** Whether the session has ended: no exchange on it can succeed. */
  get dead(): boolean {
    return this.#dead !== null;
  }

  close(): void {
    this.#die(new Error("guest session closed"));
  }
}
