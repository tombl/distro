// ChildProcess: a spawned guest process as a JS object. The agent only
// spawns and reaps; stdio and signals are plain injected syscalls on the
// pipe fds spawn returned.

import { asyncDispose } from "../disposal.ts";
import { E, O, SIG, SystemError, WEXITSTATUS, WIFSIGNALED, WTERMSIG } from "./abi.ts";
import type { GuestSession } from "./conn.ts";
import type { FsFile } from "./file.ts";
import {
  CHUNK,
  type GuestFd,
  hang_up,
  kill,
  openat,
  read,
  reap,
  set_window_size,
  unlock_terminal,
  write,
} from "./syscalls.ts";

/** A signal that can be sent to a guest process with `ChildProcess.kill`. */
export type Signal =
  | "SIGHUP"
  | "SIGINT"
  | "SIGQUIT"
  | "SIGKILL"
  | "SIGTERM"
  | "SIGUSR1"
  | "SIGUSR2";

/** Bytes of stdin buffered on the host before writes wait for the guest. */
const STDIN_BUFFER = 1024 * 1024;

const signal_numbers: Record<Signal, number> = {
  SIGHUP: SIG.HUP,
  SIGINT: SIG.INT,
  SIGQUIT: SIG.QUIT,
  SIGKILL: SIG.KILL,
  SIGTERM: SIG.TERM,
  SIGUSR1: SIG.USR1,
  SIGUSR2: SIG.USR2,
};

const signal_names = new Map<number, Signal>(
  Object.entries(signal_numbers).map(([name, number]) => [number, name as Signal]),
);

/**
 * How a guest process ended: it exited with a `code`, or a `signal` killed
 * it. Exactly one of the two is `null`.
 */
export interface CommandStatus {
  /** The process exited with code 0. */
  readonly success: boolean;
  /** The exit code, or `null` if a signal killed the process. */
  readonly code: number | null;
  /** The signal that killed the process, or `null` if it exited. */
  readonly signal: Signal | number | null;
}

/**
 * The exit status a shell would report for a process: its exit code, or
 * 128 plus the number of the signal that killed it.
 *
 * @example Exit with a guest command's status
 * ```ts
 * const result = await guest.run(["make"]);
 * process.exitCode = exitCode(result.status);
 * ```
 */
export function exitCode({ code, signal }: CommandStatus): number {
  if (signal === null) return code ?? 0;
  return 128 + (typeof signal === "number" ? signal : signal_numbers[signal]);
}

/**
 * What one of a process's standard descriptors is connected to, in the
 * `stdio` spawn option:
 *
 * - `"pipe"`: a pipe to the host, read or written through the matching
 *   `ChildProcess` stream.
 * - `"null"`: `/dev/null`.
 * - `"stdout"`: for standard error only, whatever standard output is
 *   connected to, like `2>&1` in a shell.
 * - An `FsFile` from `guest.fs.open`: that guest file, sharing its offset.
 */
export type StdioSpec = "pipe" | "null" | "stdout" | FsFile;

/** The size of a terminal, in character cells. */
export interface TerminalSize {
  readonly rows: number;
  readonly columns: number;
}

/** Makes a pseudoterminal: the host's side of it, and the path of the process's. */
export async function open_terminal(session: GuestSession, { rows, columns }: TerminalSize) {
  const fd = await openat(session, "/dev/ptmx", O.RDWR | O.NOCTTY, 0);
  try {
    // Sized before the process can ask.
    await set_window_size(fd, rows, columns);
    return { fd, path: await unlock_terminal(fd) };
  } catch (error) {
    await fd.close().catch(() => {});
    throw error;
  }
}

export interface ChildProcessInit {
  session: GuestSession;
  pid: number;
  stdin: GuestFd | null;
  stdout: GuestFd | null;
  stderr: GuestFd | null;
  /** The host's side of the terminal the process is on, instead of pipes. */
  terminal?: GuestFd;
  signal?: AbortSignal;
  /** Returns the process slot client.ts acquired; called exactly once, when
   *  the reap settles, because until then this process may hold blocked
   *  lanes. */
  release: () => void;
}

// A descriptor that isn't a pipe has nothing behind its stream. Closing
// stdin then does nothing, and writing to it is a mistake.
const no_output = () =>
  new ReadableStream<Uint8Array>({ start: (controller) => controller.close() });
const no_input = () =>
  new WritableStream<Uint8Array>({
    write() {
      throw new TypeError("the process's stdin is not a pipe");
    },
  });

/**
 * A guest process spawned by `guest.spawn`.
 *
 * `stdin` is a `WritableStream`, `stdout` and `stderr` are
 * `ReadableStream`s, and `status` resolves when the process exits. The
 * process is an async disposable, so `await using` kills it and waits for
 * it to be reaped when the block ends.
 *
 * A process spawned with the `terminal` spawn option runs on a guest
 * pseudoterminal instead of pipes. `stdin` is then what the user types and
 * `stdout` is what the terminal displays, with the process's standard error
 * mixed in, so `stderr` is always empty.
 *
 * With the `stdio` spawn option, a stream whose descriptor is not `"pipe"`
 * has nothing behind it: `stdout` or `stderr` is empty, and `stdin` rejects
 * writes, while closing it does nothing.
 */
export class ChildProcess implements AsyncDisposable {
  /** Process ID in the guest. */
  readonly pid: number;
  /**
   * A `WritableStream<Uint8Array>` connected to the process's stdin. Close
   * it to send EOF, which is how programs such as `cat` know to finish. A
   * terminal has no end of input, so closing a terminal process's stdin only
   * stops writes. Write `\x04`, the Ctrl-D a user would type, instead.
   *
   * Writes are buffered on the host side, so filling stdin before reading
   * stdout does not deadlock, even once the guest's pipe is full. Once more
   * than 1 MiB is buffered, writes wait for the guest to catch up, so a
   * fast producer cannot exhaust host memory.
   *
   * @example Feed input to a command
   * ```ts
   * const process = await guest.spawn(["cat"]);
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
   * const process = await guest.spawn([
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
  /** The process runs on a terminal: it was spawned with `terminal`. */
  readonly terminal: boolean;
  /**
   * Resolves to the process's `CommandStatus` when it exits. If the process
   * was aborted through the `signal` spawn option, rejects with the abort
   * reason instead.
   *
   * @example Check how a command ended
   * ```ts
   * const process = await guest.spawn(["sh", "-c", "exit 37"]);
   * console.log(await process.status);
   * // { success: false, code: 37, signal: null }
   * ```
   */
  readonly status: Promise<CommandStatus>;

  readonly #session: GuestSession;
  readonly #fds: readonly (GuestFd | null)[];
  readonly #terminal?: GuestFd;
  // Both stdin and stdout are the terminal, so it stays until neither needs it.
  #terminal_users = 2;
  #terminal_read: Promise<unknown> = Promise.resolve();
  #terminal_closed?: Promise<void>;
  // Calls to the guest can overtake each other, so a resize waits for the one
  // before it: the terminal must end at the latest size.
  #resized: Promise<void> = Promise.resolve();

  #close?: Promise<void>;
  #aborted = false;
  #abort_reason: unknown;
  #remove_abort = () => {};
  #stdin_tail: Promise<void> = Promise.resolve();
  #stdin_buffered = 0;
  #stdin_error: unknown = null;
  #stdin_stopped = false;
  // Set once the guest has reaped the process, after which its pid is not
  // ours to signal.
  #reaped = false;

  constructor(init: ChildProcessInit) {
    const { session, pid, stdin, stdout, stderr, terminal, signal, release } = init;
    this.pid = pid;
    this.#session = session;
    this.#fds = [stdin, stdout, stderr];
    this.#terminal = terminal;
    this.terminal = terminal !== undefined;
    const input = terminal ?? stdin;
    this.stdin = input ? this.#input_stream(input) : no_input();
    this.stdout = terminal
      ? this.#terminal_stream(terminal)
      : stdout
        ? this.#output_stream(stdout)
        : no_output();
    this.stderr = stderr ? this.#output_stream(stderr) : no_output();
    this.status = this.#reap(release);
    void this.status.catch(() => {});

    if (signal) {
      const abort = () => {
        this.#aborted = true;
        this.#abort_reason = signal.reason;
        void this.close().catch(() => {});
      };
      signal.addEventListener("abort", abort, { once: true });
      this.#remove_abort = () => signal.removeEventListener("abort", abort);
      if (signal.aborted) abort();
    }
  }

  #input_stream(stdin: GuestFd): WritableStream<Uint8Array> {
    const pump = async (data: Uint8Array) => {
      let offset = 0;
      while (!this.#stdin_stopped && offset < data.byteLength) {
        const written = await write(stdin, data.subarray(offset, offset + CHUNK));
        if (written === 0) throw new SystemError(E.IO);
        offset += written;
      }
    };
    return new WritableStream({
      start: (controller) => {
        // A write that waits for the guest holds off abort() below until it
        // settles, so stop it first.
        const abort = () => void this.close().catch(() => {});
        controller.signal.addEventListener("abort", abort, { once: true });
      },
      write: (chunk) => {
        // A blocking injected write returns only once the guest pipe accepts
        // the bytes, and the pipe drains through the child and back out via
        // stdout — awaiting it here would deadlock callers that fill stdin
        // before reading stdout. Buffer host-side and pump in the background;
        // failures surface on the next write or on close.
        if (this.#stdin_error !== null) {
          return Promise.reject(this.#stdin_error);
        }
        if (this.#stdin_stopped) return Promise.reject(new Error("the process is closed"));
        // Not slice(), which on a Buffer still shares the caller's memory.
        const data = new Uint8Array(chunk);
        this.#stdin_buffered += data.byteLength;
        this.#stdin_tail = this.#stdin_tail
          .then(() => {
            if (this.#stdin_error !== null) return;
            return pump(data);
          })
          .catch((error) => {
            this.#stdin_error = error;
          })
          .finally(() => (this.#stdin_buffered -= data.byteLength));
        return this.#stdin_buffered > STDIN_BUFFER ? this.#stdin_tail : Promise.resolve();
      },
      close: async () => {
        if (this.#terminal) {
          // If stdout is gone too, this ends a write that nothing reads.
          const released = this.#release_terminal();
          await this.#stdin_tail;
          await released;
          if (this.#stdin_error !== null && !this.#terminal_closed) throw this.#stdin_error;
          return;
        }
        await this.#stdin_tail;
        await stdin.close();
        if (this.#stdin_error !== null) throw this.#stdin_error;
      },
      // An injected write cannot be cancelled independently. Tear down the
      // process so a blocked write returns before its numeric fd is closed
      // and can be reused.
      abort: () => this.close(),
    });
  }

  #output_stream(fd: GuestFd): ReadableStream<Uint8Array> {
    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        try {
          const data = await read(fd, CHUNK);
          if (data.byteLength === 0) {
            await fd.close();
            controller.close();
          } else {
            controller.enqueue(data);
          }
        } catch (error) {
          controller.error(error);
          await fd.close().catch(() => {});
        }
      },
      cancel: () => fd.close(),
    });
  }

  #terminal_stream(terminal: GuestFd): ReadableStream<Uint8Array> {
    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        let data: Uint8Array | undefined;
        if (!this.#terminal_closed) {
          const reading = read(terminal, CHUNK);
          this.#terminal_read = reading;
          try {
            data = await reading;
          } catch (error) {
            // Reading fails with EIO once no process has the terminal open.
            // Hanging it up ends the read too.
            const ended = error instanceof SystemError && error.code === "EIO";
            if (!ended && !this.#terminal_closed) {
              controller.error(error);
              await this.#close_terminal(terminal).catch(() => {});
              return;
            }
          }
        }
        if (data?.byteLength) {
          controller.enqueue(data);
        } else {
          await this.#close_terminal(terminal);
          controller.close();
        }
      },
      cancel: () => this.#release_terminal(),
    });
  }

  async #release_terminal() {
    if (--this.#terminal_users === 0) await this.#close_terminal(this.#terminal!);
  }

  // Closing an fd doesn't end a read or write in progress on it, but hanging
  // up the terminal does.
  #close_terminal(terminal: GuestFd): Promise<void> {
    return (this.#terminal_closed ??= (async () => {
      this.#stdin_stopped = true;
      await this.#resized;
      await hang_up(terminal);
      await Promise.allSettled([this.#terminal_read, this.#stdin_tail]);
      await terminal.close();
    })());
  }

  /**
   * Resizes the process's terminal. The guest kernel sends `SIGWINCH` to
   * the terminal's foreground process group, so full-screen programs
   * redraw. Overlapping calls apply in order. Does nothing once the process
   * is closed.
   *
   * @example Follow the host terminal's size
   * ```ts
   * const shell = await guest.spawn(["sh"], {
   *   terminal: { rows: process.stdout.rows, columns: process.stdout.columns },
   * });
   * process.stdout.on("resize", () => {
   *   void shell.resize({ rows: process.stdout.rows, columns: process.stdout.columns });
   * });
   * ```
   */
  async resize({ rows, columns }: TerminalSize): Promise<void> {
    const terminal = this.#terminal;
    if (!terminal) throw new TypeError("resize needs a process spawned with `terminal`");
    if (this.#terminal_closed) return;
    const resized = this.#resized.then(() => set_window_size(terminal, rows, columns));
    // A failure is this caller's, not the next one's.
    this.#resized = resized.catch(() => {});
    await resized;
  }

  async #reap(release: () => void): Promise<CommandStatus> {
    try {
      const status = await reap(this.#session, this.pid);
      this.#reaped = true;
      if (this.#aborted) throw this.#abort_reason;
      if (WIFSIGNALED(status)) {
        const signal = signal_names.get(WTERMSIG(status)) ?? WTERMSIG(status);
        return { success: false, code: null, signal };
      }
      const code = WEXITSTATUS(status);
      return { success: code === 0, code, signal: null };
    } catch (error) {
      if (this.#aborted) throw this.#abort_reason;
      throw error;
    } finally {
      this.#remove_abort();
      release();
    }
  }

  /**
   * Sends a signal, defaulting to `SIGTERM`. `status` then resolves with
   * the signal set. Does nothing once the process has ended.
   *
   * @example Stop a runaway process
   * ```ts
   * const process = await guest.spawn(["sleep", "30"]);
   * await process.kill();
   * console.log(await process.status);
   * // { success: false, code: null, signal: "SIGTERM" }
   * ```
   */
  async kill(signal: Signal = "SIGTERM") {
    if (this.#reaped) return;
    await kill(this.#session, this.pid, signal_numbers[signal]);
  }

  /**
   * Kills the process with `SIGKILL` and closes its streams. Idempotent, and
   * also called when an `await using` scope ends. It does not wait for the
   * process to be gone, which `status` tells: a program that computes without
   * system calls does not notice the signal.
   */
  close(): Promise<void> {
    return (this.#close ??= this.#close_all());
  }

  async #close_all(): Promise<void> {
    this.#remove_abort();
    this.#stdin_stopped = true;
    // Kill before closing the pipe fds: closing an fd does not unblock a
    // read already in flight on it, but the child dying EOFs the pipe. The
    // reap is intentionally NOT cancelled: it must complete to free the
    // agent's process-table slot.
    if (!this.#reaped) await kill(this.#session, this.pid, SIG.KILL).catch(() => {});
    const hung_up = this.#terminal && this.#close_terminal(this.#terminal);
    hung_up?.catch(() => {});
    await this.#stdin_tail;
    const closes = await Promise.allSettled([hung_up, ...this.#fds.map((fd) => fd?.close())]);
    const failed = closes.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
  }

  async [asyncDispose](): Promise<void> {
    await this.close();
  }
}
