import type { GuestSession } from "./conn.ts";
import { type GuestFd } from "./syscalls.ts";
/** A signal that can be sent to a guest process with `ChildProcess.kill`. */
export type Signal = "SIGHUP" | "SIGINT" | "SIGQUIT" | "SIGKILL" | "SIGTERM" | "SIGUSR1" | "SIGUSR2";
/**
 * How a guest process ended.
 *
 * A process killed by a signal reports the signal and a `code` of `0`, so
 * check `success` rather than decoding the pair.
 */
export interface CommandStatus {
    /** The process exited with code 0. */
    readonly success: boolean;
    /** The exit code. */
    readonly code: number;
    /** The signal that killed the process, or `null` if it exited. */
    readonly signal: Signal | number | null;
}
export interface ChildProcessInit {
    session: GuestSession;
    pid: number;
    stdin: GuestFd;
    stdout: GuestFd;
    stderr: GuestFd;
    signal?: AbortSignal;
    /** Returns the process slot client.ts acquired; called exactly once, when
     *  the reap settles, because until then this process may hold blocked
     *  lanes. */
    release: () => void;
}
/**
 * A guest process spawned by `guest.exec`.
 *
 * `stdin` is a `WritableStream`, `stdout` and `stderr` are
 * `ReadableStream`s, and `status` resolves when the process exits. The
 * process is an async disposable, so `await using` kills it and waits for
 * it to be reaped when the block ends.
 */
export declare class ChildProcess implements AsyncDisposable {
    #private;
    /** Process ID in the guest. */
    readonly pid: number;
    /**
     * A `WritableStream<Uint8Array>` connected to the process's stdin. Close
     * it to send EOF, which is how programs such as `cat` know to finish.
     *
     * Writes are buffered on the host side, so filling stdin before reading
     * stdout does not deadlock, even once the guest's pipe is full.
     *
     * @example Feed input to a command
     * ```ts
     * const process = await guest.exec(["cat"]);
     * const writer = process.stdin.getWriter();
     * await writer.write(new TextEncoder().encode("hello from the page\n"));
     * await writer.close();
     * console.log(await new Response(process.stdout).text());
     * ```
     */
    readonly stdin: WritableStream<Uint8Array>;
    /**
     * The process's standard output, as a `ReadableStream<Uint8Array>`.
     * `new Response(process.stdout).text()` collects the whole output;
     * iterate the stream to handle output as it arrives.
     *
     * @example Stream output as it arrives
     * ```ts
     * const process = await guest.exec([
     *   "sh",
     *   "-c",
     *   "for i in 1 2 3; do echo line $i; sleep 1; done",
     * ]);
     * for await (const chunk of process.stdout) {
     *   console.log(new TextDecoder().decode(chunk));
     * }
     * ```
     */
    readonly stdout: ReadableStream<Uint8Array>;
    /** The process's standard error, as a `ReadableStream<Uint8Array>`. */
    readonly stderr: ReadableStream<Uint8Array>;
    /**
     * Resolves to the process's `CommandStatus` when it exits. If the process
     * was aborted through the `signal` exec option, rejects with the abort
     * reason instead.
     *
     * @example Check how a command ended
     * ```ts
     * const process = await guest.exec(["sh", "-c", "exit 37"]);
     * console.log(await process.status);
     * // { success: false, code: 37, signal: null }
     * ```
     */
    readonly status: Promise<CommandStatus>;
    constructor(init: ChildProcessInit);
    /**
     * Sends a signal, defaulting to `SIGTERM`. `status` then resolves with
     * the signal set.
     *
     * @example Stop a runaway process
     * ```ts
     * const process = await guest.exec(["sleep", "30"]);
     * await process.kill();
     * console.log(await process.status);
     * // { success: false, code: 0, signal: "SIGTERM" }
     * ```
     */
    kill(signal?: Signal): Promise<void>;
    /**
     * Kills the process with `SIGKILL` and waits for it to be reaped.
     * Idempotent, and also called when an `await using` scope ends.
     */
    close(): Promise<void>;
    [Symbol.asyncDispose](): Promise<void>;
}
