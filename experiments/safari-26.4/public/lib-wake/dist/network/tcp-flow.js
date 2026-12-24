// SPDX-License-Identifier: MIT
import { TcpRto } from "./tcp-rto.js";
export const TCP_MSS = 1460;
const MAX_TCP_PAYLOAD = 0xffff - 20 - 20; // IPv4 and TCP headers without options.
const TCP_RECEIVE_WINDOW = 0xffff;
const TCP_TIMEOUT_MS = 30_000;
/** How long the peer may stay open after a session's handler ends, as in Linux. */
const TCP_LINGER_MS = 60_000;
export const TcpFlag = { FIN: 0x01, SYN: 0x02, RST: 0x04, PSH: 0x08, ACK: 0x10 };
function sequence_add(sequence, amount) {
    return (sequence + amount) >>> 0;
}
/** One owner for a TCP flow's mutable state. Event methods never await I/O. */
export class TcpFlow {
    key;
    signal;
    options;
    abort_controller = new AbortController();
    rto = new TcpRto();
    send_queue = [];
    send_sequence;
    receive_sequence;
    peer_window;
    advertised_window = TCP_RECEIVE_WINDOW;
    // The head write owns all unacknowledged bytes. After loss we rewind
    // the transmit cursor, but ACKs up to the original high water still count.
    unacked;
    cursor = 0; // Bytes sent since unacked, including any retransmissions in this pass.
    pumping = false;
    mss;
    cwnd;
    threshold = TCP_RECEIVE_WINDOW;
    retry;
    deadline;
    sample;
    syn_retried = false;
    probe;
    probe_timeout;
    phase = "handshake";
    remote_ended = false;
    fin;
    readable;
    writable;
    connection_value;
    handshake;
    activation;
    handshake_timeout;
    linger;
    remove_external_abort;
    constructor(options) {
        this.options = options;
        this.key = options.key;
        this.unacked = this.send_sequence = options.initialSendSequence;
        this.mss = options.peerMss ?? TCP_MSS;
        this.cwnd = 10 * this.mss;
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
    receiveWindow() {
        if (!this.readable)
            return TCP_RECEIVE_WINDOW;
        const available = TCP_RECEIVE_WINDOW - this.readHighWaterMark() + (this.readable.desiredSize ?? 0);
        return Math.max(0, Math.min(TCP_RECEIVE_WINDOW, available));
    }
    // A zero high water mark prevents an automatic pull from answering the
    // SYN before the handler can refuse the connection.
    readHighWaterMark() {
        return this.options.activeOpen ? TCP_RECEIVE_WINDOW : 0;
    }
    transmit(flags, payload = new Uint8Array(), sequence = this.send_sequence) {
        const window = this.receiveWindow();
        this.advertised_window = window;
        return this.options.send({
            sequence,
            acknowledgement: this.receive_sequence,
            flags,
            window,
            payload,
        }, payload.length > this.mss ? this.mss : undefined);
    }
    sendControl(flags) {
        void this.transmit(flags).catch((error) => this.abort(error));
    }
    stopTimer() {
        clearTimeout(this.retry);
        clearTimeout(this.deadline);
        this.deadline = this.retry = undefined;
    }
    armTimer() {
        this.deadline ??= setTimeout(() => this.abort(new Error("timed out waiting for TCP acknowledgement")), TCP_TIMEOUT_MS);
        this.retry = setTimeout(() => {
            this.retry = undefined;
            this.sample = undefined;
            if (this.phase === "handshake")
                this.syn_retried = true;
            this.rto.backoff();
            this.threshold = Math.max(2 * this.mss, Math.floor(this.cursor / 2));
            this.cwnd = this.mss;
            this.cursor = 0;
            this.maybeSend();
        }, this.rto.current);
    }
    acknowledge(segment) {
        const advance = (segment.acknowledgement - this.unacked) >>> 0;
        if (advance > (this.send_sequence - this.unacked) >>> 0)
            return;
        // Ignore old window advertisements, except a probe one byte behind us.
        if (advance || ((segment.sequence - this.receive_sequence) | 0) >= -1)
            this.updatePeerWindow(segment.window);
        if (advance > 0) {
            this.stopTimer();
            const request = this.send_queue[0];
            this.unacked = segment.acknowledgement;
            this.cursor = Math.max(0, this.cursor - advance);
            if (this.sample && ((this.unacked - this.sample.end) | 0) >= 0) {
                this.rto.sample(performance.now() - this.sample.time);
                this.sample = undefined;
            }
            else if (this.syn_retried && request.flags & TcpFlag.SYN) {
                this.rto.after_retransmitted_syn();
            }
            if (request.data.length) {
                request.offset += advance;
                // Slow start, then about one MSS per round trip. Bound the number
                // of frames too, even for a peer advertising a tiny MSS.
                const increase = this.cwnd < this.threshold
                    ? Math.min(advance, this.mss)
                    : Math.max(1, Math.floor((this.mss * this.mss) / this.cwnd));
                this.cwnd = Math.min(TCP_RECEIVE_WINDOW, 64 * this.mss, this.cwnd + increase);
            }
            if (request.offset === request.data.length) {
                this.send_queue.shift();
                if (!this.send_queue.length && this.probe !== undefined)
                    this.stopProbing();
                request.done?.resolve();
            }
            if (request.flags & TcpFlag.FIN && this.remote_ended)
                this.finish();
        }
        this.maybeSend();
    }
    // A window update carries no data, so the peer won't retransmit it.
    // As in Linux tcp_xmit_probe_skb, send an empty segment one byte behind
    // the next sequence. It elicits an ACK without consuming a queued byte.
    probeWindow(delay) {
        const timer = setTimeout(() => {
            this.probe_timeout ??= setTimeout(() => this.abort(new Error("timed out probing the peer TCP window")), TCP_TIMEOUT_MS);
            void this.transmit(TcpFlag.ACK, undefined, sequence_add(this.unacked, -1)).then(() => {
                if (this.probe === timer)
                    this.probeWindow(Math.min(delay * 2, TCP_TIMEOUT_MS / 3));
            }, (error) => this.abort(error));
        }, delay);
        this.probe = timer;
    }
    stopProbing() {
        clearTimeout(this.probe);
        this.probe = undefined;
        clearTimeout(this.probe_timeout);
        this.probe_timeout = undefined;
    }
    updatePeerWindow(window) {
        // A peer that still responds may keep its window closed indefinitely.
        if (this.probe !== undefined) {
            if (window > 0)
                this.stopProbing();
            else {
                clearTimeout(this.probe_timeout);
                this.probe_timeout = undefined;
            }
        }
        this.peer_window = window;
    }
    maybeSend() {
        // A loopback peer can acknowledge synchronously inside transmit().
        if (this.pumping || this.closed)
            return;
        this.pumping = true;
        try {
            while (this.send_queue.length && !this.closed) {
                const request = this.send_queue[0];
                const syn = request.flags & TcpFlag.SYN;
                if (!syn && !this.peer_window) {
                    this.stopTimer();
                    this.sample = undefined;
                    this.cursor = 0;
                    if (this.probe === undefined)
                        this.probeWindow(this.rto.current);
                    break;
                }
                const start = request.offset + this.cursor;
                const length = Math.min(this.options.offload ? MAX_TCP_PAYLOAD : this.mss, (syn ? 1 : Math.min(this.cwnd, this.peer_window)) - this.cursor, (request.data.length || 1) - start);
                if (length <= 0)
                    break;
                // A nearly full window can strand the last byte of a 64 KiB write.
                if (this.cursor && length < this.mss && start + length < request.data.length)
                    break;
                const sequence = sequence_add(this.unacked, this.cursor);
                const fresh = sequence === this.send_sequence;
                this.cursor += length;
                if (this.cursor > (this.send_sequence - this.unacked) >>> 0)
                    this.send_sequence = sequence_add(this.unacked, this.cursor);
                // Karn's algorithm: time only bytes that have never been retransmitted.
                if (fresh && !this.sample && !syn)
                    this.sample = { end: this.send_sequence, time: performance.now() };
                const payload = request.data.subarray(start, start + length);
                void this.transmit(request.flags, payload, sequence).then(() => {
                    if (syn && !this.syn_retried && this.phase === "handshake")
                        this.sample = { end: this.send_sequence, time: performance.now() };
                }, (error) => this.abort(error));
            }
            if (!this.closed && this.cursor && this.retry === undefined)
                this.armTimer();
        }
        finally {
            this.pumping = false;
        }
    }
    startSyn(flags) {
        this.send_queue.push({ flags, data: new Uint8Array(), offset: 0 });
        this.maybeSend();
    }
    establish() {
        this.phase = "established";
        if (this.handshake_timeout !== undefined)
            clearTimeout(this.handshake_timeout);
        this.handshake_timeout = undefined;
    }
    expireHandshake(message) {
        this.handshake_timeout = setTimeout(() => this.abort(new Error(message)), TCP_TIMEOUT_MS);
    }
    startConnect(message) {
        // The streams must exist before the SYN: data or a FIN can follow the
        // SYN-ACK before the handshake promise's continuation runs.
        this.connection();
        this.handshake = Promise.withResolvers();
        this.expireHandshake(message);
        this.startSyn(TcpFlag.SYN);
        return this.handshake.promise;
    }
    startAccept(message) {
        this.expireHandshake(message);
    }
    activate() {
        if (this.options.activeOpen)
            return Promise.resolve();
        if (this.closed)
            return Promise.reject(new Error("TCP connection is closed"));
        if (this.activation)
            return this.activation.promise;
        this.activation = Promise.withResolvers();
        // Teardown can reject activation before a stream callback observes it.
        void this.activation.promise.catch(() => { });
        this.startSyn(TcpFlag.SYN | TcpFlag.ACK);
        return this.activation.promise;
    }
    setExternalAbort(signal) {
        const abort = () => this.abort(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        this.remove_external_abort = () => signal.removeEventListener("abort", abort);
        if (signal.aborted)
            abort();
    }
    write(data) {
        if (this.closed || this.fin)
            return Promise.reject(new Error("TCP connection is closed"));
        if (!data.length)
            return Promise.resolve();
        const done = Promise.withResolvers();
        this.send_queue.push({
            flags: TcpFlag.ACK | TcpFlag.PSH,
            data: new Uint8Array(data),
            offset: 0,
            done,
        });
        this.maybeSend();
        return done.promise;
    }
    end() {
        if (this.closed)
            return Promise.resolve();
        if (this.fin)
            return this.fin;
        const done = Promise.withResolvers();
        this.fin = done.promise;
        this.send_queue.push({
            flags: TcpFlag.ACK | TcpFlag.FIN,
            data: new Uint8Array(),
            offset: 0,
            done,
        });
        this.maybeSend();
        return done.promise;
    }
    handlerFinished() {
        if (this.closed)
            return;
        if (!this.activation) {
            this.rejectOutbound(new Error("TCP handler completed without using the session"));
            return;
        }
        // Nothing reads the session now, so a peer that keeps its side open would
        // hold the flow forever, or wait forever to send.
        void this.end().then(() => {
            if (this.closed)
                return;
            this.linger = setTimeout(() => this.abort(new Error("timed out waiting for the TCP peer to close")), TCP_LINGER_MS);
        }, (error) => this.abort(error));
    }
    handlerFailed(error) {
        if (this.closed)
            return;
        if (this.activation)
            this.abort(error);
        else
            this.rejectOutbound(error);
    }
    rejectOutbound(error) {
        void this.transmit(TcpFlag.RST | TcpFlag.ACK, new Uint8Array(), 0).catch(() => { });
        this.finish(error ?? new Error("TCP connection rejected"));
    }
    onPacket(segment) {
        if (this.closed)
            return;
        if (segment.flags & TcpFlag.RST) {
            this.finish(new Error("peer reset TCP connection"));
            return;
        }
        if (this.phase === "handshake") {
            if (this.options.activeOpen) {
                if ((segment.flags & (TcpFlag.SYN | TcpFlag.ACK)) !== (TcpFlag.SYN | TcpFlag.ACK) ||
                    segment.acknowledgement !== this.send_sequence)
                    return;
                this.mss = segment.mss ?? TCP_MSS;
                this.cwnd = (this.syn_retried ? 1 : 10) * this.mss;
                this.receive_sequence = sequence_add(segment.sequence, 1);
                this.establish();
                this.acknowledge(segment);
                void this.transmit(TcpFlag.ACK).then(() => {
                    if (this.closed)
                        return;
                    const handshake = this.handshake;
                    this.handshake = undefined;
                    handshake?.resolve(this.connection());
                }, (error) => this.abort(error));
                return;
            }
            // The final handshake ACK can carry the first data (or replace a lost ACK).
            if (!this.activation ||
                !(segment.flags & TcpFlag.ACK) ||
                segment.acknowledgement !== this.send_sequence ||
                segment.flags & TcpFlag.SYN)
                return;
            this.establish();
            this.activation.resolve();
        }
        if (segment.flags & TcpFlag.SYN) {
            this.sendControl(TcpFlag.ACK);
            return;
        }
        if (segment.flags & TcpFlag.ACK) {
            this.acknowledge(segment);
            if (this.closed)
                return;
        }
        const consumes = segment.payload.byteLength + (segment.flags & TcpFlag.FIN ? 1 : 0);
        if (consumes === 0) {
            // Linux probes our receive window the same way.
            if (segment.sequence === sequence_add(this.receive_sequence, -1))
                this.sendControl(TcpFlag.ACK);
            return;
        }
        // A retransmission can have different boundaries after a partial ACK.
        const skip = (this.receive_sequence - segment.sequence) >>> 0;
        if (this.remote_ended ||
            skip >= consumes ||
            segment.payload.length - skip > this.receiveWindow()) {
            this.sendControl(TcpFlag.ACK);
            return;
        }
        if (segment.payload.length > skip) {
            this.readable?.enqueue(segment.payload.slice(skip));
            this.receive_sequence = sequence_add(segment.sequence, segment.payload.length);
        }
        if (segment.flags & TcpFlag.FIN) {
            this.receive_sequence = sequence_add(this.receive_sequence, 1);
            this.remote_ended = true;
            this.readable?.close();
        }
        void this.transmit(TcpFlag.ACK).then(() => {
            if (this.fin && this.remote_ended && !this.send_queue.length)
                this.finish();
        }, (error) => this.abort(error));
    }
    onReadDemand() {
        const activate = this.options.activeOpen ? Promise.resolve() : this.activate();
        return activate.then(() => {
            // Regular ACKs already carry the current window. Batch standalone
            // updates so a slow reader doesn't send an extra ACK on every read.
            if (this.phase === "established" &&
                this.receiveWindow() - this.advertised_window >= TCP_RECEIVE_WINDOW / 2) {
                this.sendControl(TcpFlag.ACK);
            }
        });
    }
    connection() {
        if (this.connection_value)
            return this.connection_value;
        const readable = new ReadableStream({
            start: (controller) => {
                this.readable = controller;
            },
            pull: () => this.onReadDemand(),
            cancel: (reason) => this.abort(reason),
        }, {
            highWaterMark: this.readHighWaterMark(),
            size(chunk) {
                return chunk.byteLength;
            },
        });
        const writable = new WritableStream({
            start: (controller) => {
                this.writable = controller;
            },
            write: async (chunk) => {
                if (!this.options.activeOpen)
                    await this.activate();
                return this.write(chunk);
            },
            close: async () => {
                if (!this.options.activeOpen)
                    await this.activate();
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
    abort(error) {
        if (this.closed)
            return;
        void this.transmit(TcpFlag.RST | TcpFlag.ACK).catch(() => { });
        // A reset always finishes with an error: finishing without one is the
        // graceful path, which leaves the session's signal alone.
        this.finish(error ?? new Error("TCP connection reset"));
    }
    /**
     * Resets the flow and aborts its session signal, even after a graceful
     * close, so a session handler still flushing resources is released when
     * the peer leaves or the host closes.
     */
    detach(error) {
        this.abort(error);
        this.abort_controller.abort(error);
    }
    finish(error) {
        if (this.closed)
            return;
        this.phase = "closed";
        this.stopProbing();
        clearTimeout(this.linger);
        this.options.onClose(error === undefined
            ? {
                flags: TcpFlag.ACK,
                sequence: this.send_sequence,
                acknowledgement: this.receive_sequence,
                window: 0,
                payload: new Uint8Array(),
            }
            : undefined);
        if (this.handshake_timeout !== undefined)
            clearTimeout(this.handshake_timeout);
        const failure = error ?? new Error("TCP connection closed");
        this.stopTimer();
        for (const request of this.send_queue.splice(0))
            request.done?.reject(failure);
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
            }
            catch {
                /* Already closed. */
            }
            this.writable?.error(error);
        }
        else {
            try {
                this.readable?.close();
            }
            catch {
                /* Already closed. */
            }
        }
    }
}
