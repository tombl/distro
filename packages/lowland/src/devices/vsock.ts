// SPDX-License-Identifier: MIT

import { Struct, U16LE, U32LE, U64LE } from "../bytes/index.ts";
import { assert } from "../assert.ts";
import {
  RxQueue,
  type VirtioContext,
  type VirtioDevice,
  virtioDevice,
  type VirtioDriver,
  type Virtqueue,
  type VirtqueueChain,
} from "../virtio/index.ts";

class VsockConfig extends Struct({ guest_cid: U64LE }) {}

class VsockHeader extends Struct({
  src_cid: U64LE,
  dst_cid: U64LE,
  src_port: U32LE,
  dst_port: U32LE,
  len: U32LE,
  type: U16LE,
  op: U16LE,
  flags: U32LE,
  buf_alloc: U32LE,
  fwd_cnt: U32LE,
}) {}

const VsockType = { STREAM: 1 } as const;

const VsockOp = {
  REQUEST: 1,
  RESPONSE: 2,
  RST: 3,
  SHUTDOWN: 4,
  RW: 5,
  CREDIT_UPDATE: 6,
  CREDIT_REQUEST: 7,
} as const;

const VsockShutdown = {
  RCV: 1,
  SEND: 2,
} as const;

const HOST_CID = 2n;
const DEFAULT_VSOCK_BUF_ALLOC = 256 * 1024;
const MAX_VSOCK_PAYLOAD = 2048;
/**
 * Local ports for host-initiated connections come from [2**30, 2**31), so
 * they can never collide with listeners, which must bind below the range.
 * The fixed 01 prefix also marks these ports as host-allocated in traces.
 */
const EPHEMERAL_PORT_BASE = 1 << 30;

function concat_bytes(chunks: Uint8Array[]) {
  const length = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** A stream connection between this process and a guest, over vsock. */
export interface VsockConnection {
  /** Reads the next chunk; an empty chunk means the peer closed. */
  read(): Promise<Uint8Array>;
  /** Reads `length` bytes, or fewer if the peer closes first. */
  readExactly(length: number): Promise<Uint8Array>;
  /** Writes data, waiting for credit when the peer's buffer is full. */
  write(data: Uint8Array): Promise<void>;
  /** Closes the connection. */
  close(): void;
}

interface VsockConnectionController {
  readonly connection: VsockConnection;
  readonly local_port: number;
  readonly peer_port: number;
  readonly bytes_read: number;
  update_credit(buf_alloc: number, fwd_cnt: number): void;
  enqueue(data: Uint8Array): void;
  end_from_peer(): void;
  end_writes_from_peer(): void;
  close_from_peer(): void;
}

interface VsockConnectionOps {
  send(op: number, flags: number, payload: Uint8Array, fwd_cnt: number): void;
  close(): void;
}

function create_vsock_connection(
  ops: VsockConnectionOps,
  local_port: number,
  peer_port: number,
): VsockConnectionController {
  const read_buffer: Uint8Array[] = [];
  const read_waiters: ((value: Uint8Array) => void)[] = [];
  const credit_waiters: (() => void)[] = [];
  let closed = false;
  let read_ended = false;
  let write_ended = false;
  let bytes_read = 0;
  let bytes_written = 0;
  let last_credit_update = 0;
  let peer_buf_alloc = DEFAULT_VSOCK_BUF_ALLOC;
  let peer_fwd_cnt = 0;
  let read_tail: Promise<unknown> = Promise.resolve();
  let write_tail = Promise.resolve();

  function wake_credit_waiters() {
    while (credit_waiters.length > 0) credit_waiters.shift()!();
  }

  function end_from_peer() {
    if (closed || read_ended) return;
    read_ended = true;
    while (read_waiters.length > 0) {
      read_waiters.shift()!(new Uint8Array());
    }
  }

  function end_writes_from_peer() {
    if (closed || write_ended) return;
    write_ended = true;
    wake_credit_waiters();
  }

  function close_from_peer() {
    if (closed) return;
    closed = true;
    while (read_waiters.length > 0) {
      read_waiters.shift()!(new Uint8Array());
    }
    wake_credit_waiters();
  }

  async function read_chunk(): Promise<Uint8Array> {
    const chunk = read_buffer.shift();
    if (chunk) return chunk;
    if (closed || read_ended) return new Uint8Array();
    return new Promise((resolve) => read_waiters.push(resolve));
  }

  function consume(length: number) {
    bytes_read = (bytes_read + length) >>> 0;
    const consumed = (bytes_read - last_credit_update) >>> 0;
    if (consumed >= DEFAULT_VSOCK_BUF_ALLOC / 4) {
      last_credit_update = bytes_read;
      ops.send(VsockOp.CREDIT_UPDATE, 0, new Uint8Array(), bytes_read);
    }
  }

  async function read_serialized(): Promise<Uint8Array> {
    const chunk = await read_chunk();
    consume(chunk.byteLength);
    return chunk;
  }

  async function read_exactly_serialized(length: number): Promise<Uint8Array> {
    const out = new Uint8Array(length);
    let offset = 0;
    while (offset < length) {
      const chunk = await read_chunk();
      if (chunk.byteLength === 0) break;
      const n = Math.min(chunk.byteLength, length - offset);
      out.set(chunk.subarray(0, n), offset);
      offset += n;
      consume(n);
      if (n < chunk.byteLength) {
        read_buffer.unshift(chunk.subarray(n).slice());
      }
    }
    return out.subarray(0, offset);
  }

  /** A read may take several chunks, so the next one starts once it has them all. */
  function read_next(operation: () => Promise<Uint8Array>): Promise<Uint8Array> {
    const result = read_tail.then(operation);
    read_tail = result.catch(() => {});
    return result;
  }

  async function write_serialized(data: Uint8Array) {
    let offset = 0;
    while (offset < data.byteLength) {
      if (closed) throw new Error("vsock connection is closed");
      if (write_ended) throw new Error("vsock peer shut down its receive side");
      const used = (bytes_written - peer_fwd_cnt) >>> 0;
      const available = Math.max(0, peer_buf_alloc - used);
      if (available === 0) {
        await new Promise<void>((resolve) => credit_waiters.push(resolve));
        continue;
      }
      const n = Math.min(MAX_VSOCK_PAYLOAD, available, data.byteLength - offset);
      ops.send(VsockOp.RW, 0, data.subarray(offset, offset + n), bytes_read);
      offset += n;
      bytes_written = (bytes_written + n) >>> 0;
    }
  }

  function write(data: Uint8Array): Promise<void> {
    const bytes = data.slice();
    const result = write_tail.then(() => write_serialized(bytes));
    write_tail = result.catch(() => {});
    return result;
  }

  const connection: VsockConnection = {
    read: () => read_next(read_serialized),
    readExactly: (length) => read_next(() => read_exactly_serialized(length)),
    write,
    close() {
      if (closed) return;
      ops.close();
      close_from_peer();
    },
  };

  return {
    connection,
    local_port,
    peer_port,
    get bytes_read() {
      return bytes_read;
    },
    update_credit(buf_alloc, fwd_cnt) {
      peer_buf_alloc = buf_alloc;
      peer_fwd_cnt = fwd_cnt;
      wake_credit_waiters();
    },
    enqueue(data) {
      if (closed || read_ended || data.byteLength === 0) return;
      const waiter = read_waiters.shift();
      if (waiter) waiter(data);
      else read_buffer.push(data.slice());
    },
    end_from_peer,
    end_writes_from_peer,
    close_from_peer,
  };
}

interface VsockConnectionState {
  controller: VsockConnectionController;
  connected: boolean;
  peer_shutdown: number;
  resolve?(connection: VsockConnection): void;
  reject?(error: Error): void;
}

/** A listener for guest-initiated vsock connections on one port. */
export interface VsockListener {
  /** The port this listener is bound to. */
  readonly port: number;
  /** Unbinds the port; new connection attempts are reset. */
  close(): void;
  /** Resolves once the listener is closed and every handler has settled. */
  readonly finished: Promise<void>;
}

interface VsockListenerState {
  dispatch(key: string, controller: VsockConnectionController): void;
  close(): void;
}

type VsockHandler = (connection: VsockConnection) => void | PromiseLike<void>;

/**
 * A virtio-vsock device: stream sockets between the guest and this process,
 * addressed by port.
 */
export interface VsockDevice extends VirtioDevice {
  /** Connects to a vsock listener on `port` in the guest. */
  connect(
    port: number,
    options?: {
      /**
       * Connection timeout in milliseconds. Defaults to 5000 until the guest
       * first answers, and to none after that: a guest whose programs keep
       * every CPU busy answers late.
       */
      timeoutMs?: number;
    },
  ): Promise<VsockConnection>;
  /**
   * Listens for guest connections to `port`, invoking `handler` once per
   * connection. The connection lives exactly as long as the handler: when
   * the returned promise resolves the connection is closed, and when it
   * rejects the connection is reset. Throws if `port` is already bound.
   * Device shutdown resets open connections and waits for running handlers.
   */
  listen(port: number, handler: VsockHandler): VsockListener;
}

function read_tx_packet(chain: VirtqueueChain) {
  const readable = Array.from(chain, (desc) => {
    assert(!desc.writable, "vsock tx descriptor must be readable");
    return desc.array;
  });
  const header_bytes = concat_bytes(readable);
  const header = new VsockHeader(header_bytes);
  const payload = header_bytes.subarray(VsockHeader.size, VsockHeader.size + header.len);
  return { header, payload };
}

class VsockDriver implements VirtioDriver {
  readonly id = 19;
  readonly queues = 3;
  readonly config = new Uint8Array(VsockConfig.size);
  readonly #lifetime: AbortSignal;
  readonly #guest_cid: bigint;
  readonly #rx = new RxQueue();
  // Packets are small and bounded by the peer's credit, so they queue here
  // until the guest posts buffers for them.
  readonly #pending: Uint8Array[] = [];
  // Keyed by local and peer port, so several guest sockets can share one
  // listening port.
  readonly #connections = new Map<string, VsockConnectionState>();
  readonly #listeners = new Map<number, VsockListenerState>();
  readonly #local_ports = new Set<number>();
  // A guest's reset ends their connections but does not wait for them. Closing
  // the device does.
  readonly #handlers = new Set<Promise<void>>();
  #local_port_last = 0;
  #guest_answered = false;

  constructor({ signal }: VirtioContext, guest_cid: bigint) {
    new VsockConfig(this.config).guest_cid = guest_cid;
    this.#guest_cid = guest_cid;
    this.#lifetime = signal;
    // Ending the connections unblocks the handlers that `close()` waits for.
    signal.addEventListener("abort", () => {
      for (const listener of this.#listeners.values()) listener.close();
      this.#disconnect("vsock device closed while connecting");
      this.#rx.close();
    });
  }

  #allocate_port() {
    do {
      this.#local_port_last = ((this.#local_port_last + 1) & ~(1 << 31)) | EPHEMERAL_PORT_BASE;
    } while (this.#local_ports.has(this.#local_port_last));
    this.#local_ports.add(this.#local_port_last);
    return this.#local_port_last;
  }

  #remove(key: string, state: VsockConnectionState) {
    this.#connections.delete(key);
    this.#local_ports.delete(state.controller.local_port);
  }

  #flush() {
    while (
      this.#pending.length > 0 &&
      this.#rx.deliver((chain) => {
        const packet = this.#pending.shift()!;
        const [desc, next_desc] = chain;
        assert(desc && desc.writable, "vsock rx buffer must be writable");
        assert(!next_desc, "vsock rx buffer should be a single descriptor");
        desc.array.set(packet);
        return packet.byteLength;
      })
    );
  }

  #send_packet(
    local_port: number,
    peer_port: number,
    op: number,
    flags: number,
    payload: Uint8Array,
    fwd_cnt: number,
    type: number = VsockType.STREAM,
  ) {
    const packet = new Uint8Array(VsockHeader.size + payload.byteLength);
    const hdr = new VsockHeader(packet);
    hdr.src_cid = HOST_CID;
    hdr.dst_cid = this.#guest_cid;
    hdr.src_port = local_port;
    hdr.dst_port = peer_port;
    hdr.len = payload.byteLength;
    hdr.type = type;
    hdr.op = op;
    hdr.flags = flags;
    hdr.buf_alloc = DEFAULT_VSOCK_BUF_ALLOC;
    hdr.fwd_cnt = fwd_cnt;
    packet.set(payload, VsockHeader.size);

    this.#pending.push(packet);
    this.#flush();
  }

  #send(
    connection: VsockConnectionController,
    op: number,
    flags: number,
    payload: Uint8Array,
    fwd_cnt = connection.bytes_read,
  ) {
    this.#send_packet(connection.local_port, connection.peer_port, op, flags, payload, fwd_cnt);
  }

  /**
   * Refuses a packet with no matching connection, like the kernel's
   * `virtio_transport_reset_no_sock`: reply RST unless resetting a reset.
   */
  #reset_no_sock(header: VsockHeader) {
    if (header.op === VsockOp.RST) return;
    this.#send_packet(
      header.dst_port,
      header.src_port,
      VsockOp.RST,
      0,
      new Uint8Array(),
      0,
      header.type,
    );
  }

  // The guest may reuse a port pair once a connection is gone, so anything
  // acting for an old controller must check it is still the current one.
  #current(key: string, controller: VsockConnectionController) {
    const state = this.#connections.get(key);
    return state?.controller === controller ? state : undefined;
  }

  #connection(local_port: number, peer_port: number) {
    const key = `${local_port}:${peer_port}`;
    const controller: VsockConnectionController = create_vsock_connection(
      {
        send: (op, flags, payload, fwd_cnt) => {
          if (this.#lifetime.aborted || !this.#current(key, controller)) return;
          this.#send_packet(local_port, peer_port, op, flags, payload, fwd_cnt);
        },
        close: () => {
          if (this.#lifetime.aborted || !this.#current(key, controller)) return;
          this.#send(
            controller,
            VsockOp.SHUTDOWN,
            VsockShutdown.RCV | VsockShutdown.SEND,
            new Uint8Array(),
          );
        },
      },
      local_port,
      peer_port,
    );
    return { key, controller };
  }

  #abort(key: string, controller: VsockConnectionController) {
    const state = this.#current(key, controller);
    if (state && !this.#lifetime.aborted) this.#send(controller, VsockOp.RST, 0, new Uint8Array());
    controller.close_from_peer();
    if (state) this.#remove(key, state);
  }

  #handle_request(header: VsockHeader) {
    const listener = this.#listeners.get(header.dst_port);
    if (!listener) return this.#reset_no_sock(header);

    const { key, controller } = this.#connection(header.dst_port, header.src_port);
    controller.update_credit(header.buf_alloc, header.fwd_cnt);
    this.#connections.set(key, { controller, connected: true, peer_shutdown: 0 });
    this.#send(controller, VsockOp.RESPONSE, 0, new Uint8Array(), 0);
    listener.dispatch(key, controller);
  }

  #handle_tx_packet(header: VsockHeader, payload: Uint8Array) {
    if (header.type !== VsockType.STREAM) return this.#reset_no_sock(header);

    const key = `${header.dst_port}:${header.src_port}`;
    const state = this.#connections.get(key);
    if (!state) {
      if (header.op === VsockOp.REQUEST) this.#handle_request(header);
      else this.#reset_no_sock(header);
      return;
    }

    const connection = state.controller;
    connection.update_credit(header.buf_alloc, header.fwd_cnt);

    switch (header.op) {
      case VsockOp.RESPONSE:
        state.connected = true;
        state.resolve?.(connection.connection);
        break;
      case VsockOp.RW:
        connection.enqueue(payload);
        break;
      case VsockOp.CREDIT_UPDATE:
        break;
      case VsockOp.CREDIT_REQUEST:
        this.#send(connection, VsockOp.CREDIT_UPDATE, 0, new Uint8Array());
        break;
      case VsockOp.SHUTDOWN:
        state.peer_shutdown |= header.flags & (VsockShutdown.RCV | VsockShutdown.SEND);
        if (state.peer_shutdown & VsockShutdown.SEND) connection.end_from_peer();
        if (state.peer_shutdown & VsockShutdown.RCV) connection.end_writes_from_peer();
        if (state.peer_shutdown === (VsockShutdown.RCV | VsockShutdown.SEND)) {
          this.#send(connection, VsockOp.RST, 0, new Uint8Array());
          if (!state.connected) {
            state.reject?.(new Error("guest shut down vsock connection"));
          }
          connection.close_from_peer();
          this.#remove(key, state);
        }
        break;
      case VsockOp.RST:
        if (!state.connected) {
          state.reject?.(new Error("guest reset vsock connection"));
        }
        connection.close_from_peer();
        this.#remove(key, state);
        break;
      default:
        console.warn("unknown vsock op", header.op);
    }
  }

  kick(index: number, queue: Virtqueue, signal: AbortSignal) {
    switch (index) {
      case 0:
        this.#rx.post(queue, signal);
        this.#flush();
        break;
      case 1:
        this.#guest_answered = true;
        for (const chain of queue) {
          const { header, payload } = read_tx_packet(chain);
          this.#handle_tx_packet(header, payload);
          chain.release(0);
        }
        break;
      // Event buffers (queue 2) are only needed for host transport reset,
      // which is not supported yet.
    }
  }

  reset() {
    this.#guest_answered = false;
    this.#pending.length = 0;
    this.#disconnect("vsock device reset while connecting");
  }

  #disconnect(reason: string) {
    for (const state of this.#connections.values()) {
      if (!state.connected) state.reject?.(new Error(reason));
      state.controller.close_from_peer();
    }
    this.#connections.clear();
    this.#local_ports.clear();
  }

  async close() {
    await Promise.all(this.#handlers);
  }

  // The kernel cannot interrupt a program that computes, so a late answer from a
  // guest that is up doesn't mean that it is gone.
  connect(
    port: number,
    { timeoutMs = this.#guest_answered ? undefined : 5000 }: { timeoutMs?: number } = {},
  ) {
    if (this.#lifetime.aborted) {
      return Promise.reject(new Error("vsock device is closed"));
    }
    const { key, controller } = this.#connection(this.#allocate_port(), port);

    const promise = new Promise<VsockConnection>((resolve, reject) => {
      const time_out = () => {
        this.#send(controller, VsockOp.RST, 0, new Uint8Array(), 0);
        const state = this.#connections.get(key);
        if (state) this.#remove(key, state);
        controller.close_from_peer();
        reject(new Error(`timed out connecting to guest vsock port ${port}`));
      };
      const timeout = timeoutMs !== undefined ? setTimeout(time_out, timeoutMs) : undefined;

      this.#connections.set(key, {
        controller,
        connected: false,
        peer_shutdown: 0,
        resolve(value) {
          clearTimeout(timeout);
          resolve(value);
        },
        reject(error) {
          clearTimeout(timeout);
          reject(error);
        },
      });
    });

    this.#send(controller, VsockOp.REQUEST, 0, new Uint8Array(), 0);
    return promise;
  }

  listen(port: number, handler: VsockHandler): VsockListener {
    assert(!this.#lifetime.aborted, "vsock device is closed");
    assert(
      Number.isInteger(port) && port > 0 && port < EPHEMERAL_PORT_BASE,
      "vsock listen ports must be integers in 1-1073741823",
    );
    assert(!this.#listeners.has(port), `vsock port ${port} is already bound`);

    let active = 0;
    let listening = true;
    const { promise: finished, resolve: resolve_finished } = Promise.withResolvers<void>();

    const settle = () => {
      if (!listening && active === 0) resolve_finished();
    };

    const close = () => {
      if (!listening) return;
      listening = false;
      this.#listeners.delete(port);
      settle();
    };

    this.#listeners.set(port, {
      close,
      dispatch: (key, controller) => {
        active += 1;
        const running = (async () => {
          try {
            await handler(controller.connection);
            controller.connection.close();
          } catch (error) {
            console.error(`vsock handler on port ${port} failed`, error);
            this.#abort(key, controller);
          } finally {
            active -= 1;
            settle();
          }
        })();
        this.#handlers.add(running);
        void running.finally(() => this.#handlers.delete(running));
      },
    });

    return { port, close, finished };
  }
}

/**
 * A virtio-vsock device. `guestCid` is the context ID assigned to the
 * guest, defaulting to 3.
 */
export function vsockDevice({ guestCid = 3n }: { guestCid?: bigint } = {}): VsockDevice {
  let driver!: VsockDriver;
  const device = virtioDevice((context) => (driver = new VsockDriver(context, guestCid)));
  return {
    ...device,
    connect: (port, options) => driver.connect(port, options),
    listen: (port, handler) => driver.listen(port, handler),
  };
}
