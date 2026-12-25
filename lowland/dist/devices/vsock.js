// SPDX-License-Identifier: MIT
import { Struct, U16LE, U32LE, U64LE } from "../bytes/index.js";
import { assert } from "../assert.js";
import { public_handle } from "../machine/device.js";
import { VirtioDevice } from "../virtio/device.js";
import { RxQueue } from "../virtio/rx.js";
class VsockConfig extends Struct({ guest_cid: U64LE }) {
}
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
}) {
}
const VsockType = { STREAM: 1 };
const VsockOp = {
    REQUEST: 1,
    RESPONSE: 2,
    RST: 3,
    SHUTDOWN: 4,
    RW: 5,
    CREDIT_UPDATE: 6,
    CREDIT_REQUEST: 7,
};
const VsockShutdown = {
    RCV: 1,
    SEND: 2,
};
const HOST_CID = 2n;
const DEFAULT_VSOCK_BUF_ALLOC = 256 * 1024;
const MAX_VSOCK_PAYLOAD = 2048;
/**
 * Local ports for host-initiated connections come from [2**30, 2**31), so
 * they can never collide with listeners, which must bind below the range.
 * The fixed 01 prefix also marks these ports as host-allocated in traces.
 */
const EPHEMERAL_PORT_BASE = 1 << 30;
function concat_bytes(chunks) {
    const length = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return bytes;
}
function create_vsock_connection(ops, local_port, peer_port) {
    const read_buffer = [];
    const read_waiters = [];
    const credit_waiters = [];
    let closed = false;
    let read_ended = false;
    let write_ended = false;
    let bytes_read = 0;
    let bytes_written = 0;
    let last_credit_update = 0;
    let peer_buf_alloc = DEFAULT_VSOCK_BUF_ALLOC;
    let peer_fwd_cnt = 0;
    let write_tail = Promise.resolve();
    function wake_credit_waiters() {
        while (credit_waiters.length > 0)
            credit_waiters.shift()();
    }
    function end_from_peer() {
        if (closed || read_ended)
            return;
        read_ended = true;
        while (read_waiters.length > 0) {
            read_waiters.shift()(new Uint8Array());
        }
    }
    function end_writes_from_peer() {
        if (closed || write_ended)
            return;
        write_ended = true;
        wake_credit_waiters();
    }
    function close_from_peer() {
        if (closed)
            return;
        closed = true;
        while (read_waiters.length > 0) {
            read_waiters.shift()(new Uint8Array());
        }
        wake_credit_waiters();
    }
    async function read_chunk() {
        const chunk = read_buffer.shift();
        if (chunk)
            return chunk;
        if (closed || read_ended)
            return new Uint8Array();
        return new Promise((resolve) => read_waiters.push(resolve));
    }
    function consume(length) {
        bytes_read = (bytes_read + length) >>> 0;
        const consumed = (bytes_read - last_credit_update) >>> 0;
        if (consumed >= DEFAULT_VSOCK_BUF_ALLOC / 4) {
            last_credit_update = bytes_read;
            ops.send(VsockOp.CREDIT_UPDATE, 0, new Uint8Array(), bytes_read);
        }
    }
    async function read() {
        const chunk = await read_chunk();
        consume(chunk.byteLength);
        return chunk;
    }
    async function read_exactly(length) {
        const out = new Uint8Array(length);
        let offset = 0;
        while (offset < length) {
            const chunk = await read_chunk();
            if (chunk.byteLength === 0)
                break;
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
    async function write_serialized(data) {
        let offset = 0;
        while (offset < data.byteLength) {
            if (closed)
                throw new Error("vsock connection is closed");
            if (write_ended)
                throw new Error("vsock peer shut down its receive side");
            const used = (bytes_written - peer_fwd_cnt) >>> 0;
            const available = Math.max(0, peer_buf_alloc - used);
            if (available === 0) {
                await new Promise((resolve) => credit_waiters.push(resolve));
                continue;
            }
            const n = Math.min(MAX_VSOCK_PAYLOAD, available, data.byteLength - offset);
            ops.send(VsockOp.RW, 0, data.subarray(offset, offset + n), bytes_read);
            offset += n;
            bytes_written = (bytes_written + n) >>> 0;
        }
    }
    function write(data) {
        const bytes = data.slice();
        const result = write_tail.then(() => write_serialized(bytes));
        write_tail = result.catch(() => { });
        return result;
    }
    const connection = {
        read,
        readExactly: read_exactly,
        write,
        close() {
            if (closed)
                return;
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
            if (closed || read_ended || data.byteLength === 0)
                return;
            const waiter = read_waiters.shift();
            if (waiter)
                waiter(data);
            else
                read_buffer.push(data.slice());
        },
        end_from_peer,
        end_writes_from_peer,
        close_from_peer,
    };
}
function read_tx_packet(chain) {
    const readable = Array.from(chain, (desc) => {
        assert(!desc.writable, "vsock tx descriptor must be readable");
        return desc.array;
    });
    const header_bytes = concat_bytes(readable);
    const header = new VsockHeader(header_bytes);
    const payload = header_bytes.subarray(VsockHeader.size, VsockHeader.size + header.len);
    return { header, payload };
}
class VirtioVsock extends VirtioDevice {
    #guest_cid;
    #rx = new RxQueue();
    // Packets are small and bounded by the peer's credit, so they queue here
    // until the guest posts buffers for them.
    #pending = [];
    // Keyed by local and peer port, so several guest sockets can share one
    // listening port.
    #connections = new Map();
    #listeners = new Map();
    #local_ports = new Set();
    #local_port_last = 0;
    constructor(guest_cid) {
        const config = new Uint8Array(VsockConfig.size);
        new VsockConfig(config).guest_cid = guest_cid;
        super({ id: 19, queues: 3, config });
        this.#guest_cid = guest_cid;
    }
    #allocate_port() {
        do {
            this.#local_port_last = ((this.#local_port_last + 1) & ~(1 << 31)) | EPHEMERAL_PORT_BASE;
        } while (this.#local_ports.has(this.#local_port_last));
        this.#local_ports.add(this.#local_port_last);
        return this.#local_port_last;
    }
    #remove(key, state) {
        this.#connections.delete(key);
        this.#local_ports.delete(state.controller.local_port);
    }
    #flush() {
        while (this.#pending.length > 0 &&
            this.#rx.deliver((chain) => {
                const packet = this.#pending.shift();
                const [desc, next_desc] = chain;
                assert(desc && desc.writable, "vsock rx buffer must be writable");
                assert(!next_desc, "vsock rx buffer should be a single descriptor");
                desc.array.set(packet);
                return packet.byteLength;
            }))
            ;
    }
    #send_packet(local_port, peer_port, op, flags, payload, fwd_cnt, type = VsockType.STREAM) {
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
    #send(connection, op, flags, payload, fwd_cnt = connection.bytes_read) {
        this.#send_packet(connection.local_port, connection.peer_port, op, flags, payload, fwd_cnt);
    }
    /**
     * Refuses a packet with no matching connection, like the kernel's
     * `virtio_transport_reset_no_sock`: reply RST unless resetting a reset.
     */
    #reset_no_sock(header) {
        if (header.op === VsockOp.RST)
            return;
        this.#send_packet(header.dst_port, header.src_port, VsockOp.RST, 0, new Uint8Array(), 0, header.type);
    }
    // The guest may reuse a port pair once a connection is gone, so anything
    // acting for an old controller must check it is still the current one.
    #current(key, controller) {
        const state = this.#connections.get(key);
        return state?.controller === controller ? state : undefined;
    }
    #connection(local_port, peer_port) {
        const key = `${local_port}:${peer_port}`;
        const controller = create_vsock_connection({
            send: (op, flags, payload, fwd_cnt) => {
                if (this.stopped || !this.#current(key, controller))
                    return;
                this.#send_packet(local_port, peer_port, op, flags, payload, fwd_cnt);
            },
            close: () => {
                if (this.stopped || !this.#current(key, controller))
                    return;
                this.#send(controller, VsockOp.SHUTDOWN, VsockShutdown.RCV | VsockShutdown.SEND, new Uint8Array());
            },
        }, local_port, peer_port);
        return { key, controller };
    }
    #abort(key, controller) {
        const state = this.#current(key, controller);
        if (state && !this.stopped)
            this.#send(controller, VsockOp.RST, 0, new Uint8Array());
        controller.close_from_peer();
        if (state)
            this.#remove(key, state);
    }
    #handle_request(header) {
        const listener = this.#listeners.get(header.dst_port);
        if (!listener)
            return this.#reset_no_sock(header);
        const { key, controller } = this.#connection(header.dst_port, header.src_port);
        controller.update_credit(header.buf_alloc, header.fwd_cnt);
        this.#connections.set(key, { controller, connected: true, peer_shutdown: 0 });
        this.#send(controller, VsockOp.RESPONSE, 0, new Uint8Array(), 0);
        listener.dispatch(key, controller);
    }
    #handle_tx_packet(header, payload) {
        if (header.type !== VsockType.STREAM)
            return this.#reset_no_sock(header);
        const key = `${header.dst_port}:${header.src_port}`;
        const state = this.#connections.get(key);
        if (!state) {
            if (header.op === VsockOp.REQUEST)
                this.#handle_request(header);
            else
                this.#reset_no_sock(header);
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
                if (state.peer_shutdown & VsockShutdown.SEND)
                    connection.end_from_peer();
                if (state.peer_shutdown & VsockShutdown.RCV)
                    connection.end_writes_from_peer();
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
    kick(vq, queue) {
        switch (vq) {
            case 0:
                this.#rx.post(queue);
                this.#flush();
                break;
            case 1:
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
        this.#rx.reset();
        this.#pending.length = 0;
        for (const state of this.#connections.values()) {
            if (!state.connected) {
                state.reject?.(new Error("vsock device reset while connecting"));
            }
            state.controller.close_from_peer();
        }
        this.#connections.clear();
        this.#local_ports.clear();
    }
    // Handlers are tracked work, so shutdown waits for them. Unbind every
    // listener and end every connection here, before that wait, so handlers
    // blocked on reads or credit can settle.
    // Cancellation comes first, so a failure delivering the resets cannot
    // leave a handler blocked and shutdown waiting on it forever.
    stop() {
        for (const listener of [...this.#listeners.values()])
            listener.close();
        const states = [...this.#connections.values()];
        this.#connections.clear();
        this.#local_ports.clear();
        for (const state of states) {
            if (!state.connected) {
                state.reject?.(new Error("vsock device closed while connecting"));
            }
            state.controller.close_from_peer();
        }
        let failure;
        for (const { controller } of states) {
            try {
                this.#send(controller, VsockOp.RST, 0, new Uint8Array());
            }
            catch (error) {
                failure ??= { error };
            }
        }
        if (failure)
            throw failure.error;
    }
    close() {
        this.#rx.close();
    }
    connect(port, { timeoutMs = 5000 } = {}) {
        if (this.stopped) {
            return Promise.reject(new Error("vsock device is closed"));
        }
        const { key, controller } = this.#connection(this.#allocate_port(), port);
        const promise = new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                this.#send(controller, VsockOp.RST, 0, new Uint8Array(), 0);
                const state = this.#connections.get(key);
                if (state)
                    this.#remove(key, state);
                controller.close_from_peer();
                reject(new Error(`timed out connecting to guest vsock port ${port}`));
            }, timeoutMs);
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
    listen(port, handler) {
        assert(!this.stopped, "vsock device is closed");
        assert(Number.isInteger(port) && port > 0 && port < EPHEMERAL_PORT_BASE, "vsock listen ports must be integers in 1-1073741823");
        assert(!this.#listeners.has(port), `vsock port ${port} is already bound`);
        let active = 0;
        let listening = true;
        const { promise: finished, resolve: resolve_finished } = Promise.withResolvers();
        const settle = () => {
            if (!listening && active === 0)
                resolve_finished();
        };
        const close = () => {
            if (!listening)
                return;
            listening = false;
            this.#listeners.delete(port);
            settle();
        };
        this.#listeners.set(port, {
            close,
            dispatch: (key, controller) => {
                active += 1;
                this.spawn((async () => {
                    try {
                        await handler(controller.connection);
                        controller.connection.close();
                    }
                    catch (error) {
                        console.error(`vsock handler on port ${port} failed`, error);
                        this.#abort(key, controller);
                    }
                    finally {
                        active -= 1;
                        settle();
                    }
                })());
            },
        });
        return { port, close, finished };
    }
}
/**
 * A virtio-vsock device. `guestCid` is the context ID assigned to the
 * guest, defaulting to 3.
 */
export function vsockDevice({ guestCid = 3n } = {}) {
    const device = new VirtioVsock(guestCid);
    return public_handle(device, {
        connect: (port, options) => device.connect(port, options),
        listen: (port, handler) => device.listen(port, handler),
    });
}
