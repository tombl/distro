import { type Device } from "../machine/device.ts";
/** A console device whose dimensions can be changed after boot. */
export interface ConsoleDevice extends Device {
    /**
     * Changes the console's dimensions. The console boots at 80×24. The guest
     * sees the new size and delivers `SIGWINCH` to the foreground process.
     */
    resize(columns: number, rows: number): void;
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
export declare function consoleDevice(input: ReadableStream<Uint8Array> | null, output: WritableStream<Uint8Array> | null): ConsoleDevice;
