// SPDX-License-Identifier: MIT
import { Struct, U16LE } from "../bytes/index.js";
import { finishes_before } from "../internal/abort.js";
import { assert } from "../internal/assert.js";
import { RxQueue, virtioDevice, } from "../virtio/index.js";
const Features = {
    SIZE: 1n << 0n,
};
class ConsoleConfig extends Struct({
    columns: U16LE,
    rows: U16LE,
}) {
}
class ConsoleDriver {
    id = 3;
    queues = 2;
    features = Features.SIZE;
    config = new Uint8Array(ConsoleConfig.size);
    #context;
    #reader;
    #writer;
    #size = new ConsoleConfig(this.config);
    #rx = new RxQueue();
    // Linux exposes the legacy console receive queue before hvc0 is ready to
    // consume it. Its first transmit kick proves that the console handoff has
    // completed. Until then, input stays in the host stream.
    #opened = Promise.withResolvers();
    #guest_ready = false;
    #reader_cancellation;
    #writer_abortion;
    constructor(context, input, output) {
        this.#context = context;
        this.#size.columns = 80;
        this.#size.rows = 24;
        this.#reader = input?.getReader();
        try {
            this.#writer = output?.getWriter();
        }
        catch (error) {
            this.#reader?.releaseLock();
            throw error;
        }
        context.signal.addEventListener("abort", () => {
            this.#rx.close();
            this.#opened.resolve();
            this.#reader_cancellation = this.#reader?.cancel();
            this.#writer_abortion = this.#writer?.abort();
        });
        if (this.#reader)
            this.#pump(this.#reader).catch(console.error);
    }
    async #receivable() {
        while (!this.#context.signal.aborted && !(this.#guest_ready && this.#rx.available > 0)) {
            await (this.#guest_ready ? this.#rx.ready() : this.#opened.promise);
        }
        return !this.#context.signal.aborted;
    }
    // Input is read from the host stream only when the guest has a buffer for
    // it, so a fast producer is throttled by the guest. At most one chunk is
    // held here, and it survives the reset Linux performs while probing.
    async #pump(reader) {
        let chunk;
        while (await this.#receivable()) {
            if (!chunk) {
                const { value, done } = await reader.read();
                if (done)
                    return;
                if (value.byteLength > 0)
                    chunk = value;
                continue;
            }
            const pending = chunk;
            let n = 0;
            this.#rx.deliver((chain) => {
                const [desc, trailing] = chain;
                assert(desc && desc.writable, "receiver must be writable");
                assert(!trailing, "too many descriptors");
                n = Math.min(pending.byteLength, desc.array.byteLength);
                desc.array.set(pending.subarray(0, n));
                return n;
            });
            chunk = n < pending.byteLength ? pending.subarray(n) : undefined;
        }
    }
    kick(index, queue, signal) {
        if (index === 0) {
            if (this.#reader)
                this.#rx.post(queue, signal);
            return;
        }
        return this.#transmit(queue, signal);
    }
    async #transmit(queue, signal) {
        if (!this.#guest_ready) {
            this.#guest_ready = true;
            this.#opened.resolve();
        }
        for (const chain of queue) {
            let n = 0;
            for (const { array, writable } of chain) {
                assert(!writable, "transmitter must be readable");
                // The output stream may keep the chunk, so it gets a copy. Waiting for
                // it to be taken throttles the guest, but must not hold up a reset.
                const written = this.#writer?.write(array.slice());
                if (written && !(await finishes_before(signal, written)))
                    return;
                n += array.byteLength;
            }
            chain.release(n);
        }
    }
    reset() {
        // The console handoff starts over. Input still belongs to the console, so
        // wake the pump to wait on the replacement.
        this.#guest_ready = false;
        this.#opened.resolve();
        this.#opened = Promise.withResolvers();
    }
    async close() {
        const results = await Promise.allSettled([this.#reader_cancellation, this.#writer_abortion]);
        this.#reader?.releaseLock();
        this.#writer?.releaseLock();
        const failure = results.find((result) => result.status === "rejected");
        if (failure)
            throw failure.reason;
    }
    resize(columns, rows) {
        assert(Number.isInteger(columns) && columns > 0 && columns <= 0xffff, "console columns must be a positive 16-bit integer");
        assert(Number.isInteger(rows) && rows > 0 && rows <= 0xffff, "console rows must be a positive 16-bit integer");
        if (this.#size.columns === columns && this.#size.rows === rows)
            return;
        this.#size.columns = columns;
        this.#size.rows = rows;
        this.#context.updateConfig();
    }
}
/**
 * A virtio console: a byte pipe to a tty, visible in the guest as
 * `/dev/hvc0`.
 *
 * `input` is a `ReadableStream` of bytes sent to the tty, as from a keyboard.
 * It is read only as fast as the guest consumes it. `output` is a
 * `WritableStream` of bytes from the tty for a terminal to render. Either may
 * be `null`: `consoleDevice(null, output)` is a read-only console, such as a
 * boot log.
 */
export function consoleDevice(input, output) {
    let driver;
    const device = virtioDevice((context) => (driver = new ConsoleDriver(context, input, output)));
    return { ...device, resize: (columns, rows) => driver.resize(columns, rows) };
}
