// ChildProcess: a spawned guest process as a JS object. The host makes the
// pipes and terminals with injected syscalls and hands them to the process
// as posix_spawn file actions. The host's ends are nonblocking, and the
// session's poller waits for them to be ready and for the process to exit,
// so a process holds no lane while it is blocked.

import { CLD, E, O, SIG, SystemError } from "./abi.ts";
import type { GuestSession } from "./conn.ts";
import { FsFile, with_file_descriptor } from "./file.ts";
import type { TrackedChild } from "./poller.ts";
import {
  CHUNK,
  type FileAction,
  type GuestFd,
  nonblock,
  openat,
  pipe2,
  set_window_size,
  spawn,
  SPAWN,
  terminal_number,
  unlock_terminal,
} from "./syscalls.ts";
import { asyncDispose } from "../internal/disposal.ts";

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
export function exitCode(status: CommandStatus): number {
  if (status.signal === null) return status.code ?? 0;
  return 128 + (typeof status.signal === "number" ? status.signal : signal_numbers[status.signal]);
}

/** The size of a terminal, in character cells. */
export interface TerminalSize {
  readonly rows: number;
  readonly columns: number;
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

/** A process's standard descriptors, as given to spawn_stdio. */
export type Stdio = readonly [StdioSpec, StdioSpec, StdioSpec];

/** A process spawned on stdio: the host's ends of its pipes, where it has
 *  them. The host's ends are nonblocking. */
export interface SpawnedStdio {
  child: TrackedChild;
  stdin: GuestFd | null;
  stdout: GuestFd | null;
  stderr: GuestFd | null;
}

/** A process spawned on a terminal. */
export interface SpawnedTerminal {
  child: TrackedChild;
  /** The terminal's controlling side, nonblocking; the process has the
   *  other side as its standard input, output, and error. */
  terminal: GuestFd;
}

async function close_all(fds: readonly (GuestFd | null)[]) {
  await Promise.allSettled(fds.map((fd) => fd?.close()));
}

// Like Promise.all, but rejects only once every call has settled, so none is
// still using a descriptor when the caller closes it.
async function all<T extends readonly unknown[]>(
  calls: T,
): Promise<{ [K in keyof T]: Awaited<T[K]> }> {
  await Promise.allSettled(calls);
  return Promise.all(calls);
}

/** Holds each distinct file open while `use` runs with their descriptors. */
async function with_files<T>(
  files: FsFile[],
  use: (descriptors: Map<FsFile, GuestFd>) => Promise<T>,
  descriptors = new Map<FsFile, GuestFd>(),
): Promise<T> {
  const file = files.find((file) => !descriptors.has(file));
  if (!file) return use(descriptors);
  return with_file_descriptor(file, (fd) => {
    descriptors.set(file, fd);
    return with_files(files, use, descriptors);
  });
}

/**
 * Spawns a process whose standard descriptors are pipes, `/dev/null`, or
 * guest files: the host makes the pipes, the process gets them by file
 * actions, and the host then closes the process's ends. Only the host's
 * ends are nonblocking: each end of a pipe is its own open file, so the
 * process still blocks on its own.
 */
export async function spawn_stdio(
  session: GuestSession,
  argv: readonly string[],
  cwd: string,
  env: readonly string[],
  stdio: Stdio,
): Promise<SpawnedStdio> {
  const made = await Promise.allSettled(
    stdio.map((spec) => (spec === "pipe" ? pipe2(session, O.CLOEXEC) : null)),
  );
  const pipes = made.map((result) => (result.status === "fulfilled" ? result.value : null));
  // The process reads its stdin pipe and writes the others.
  const ours = pipes.map((pipe, fd) => pipe?.[fd === 0 ? 1 : 0] ?? null);
  const theirs = pipes.map((pipe, fd) => pipe?.[fd === 0 ? 0 : 1] ?? null);

  const files = stdio.filter((spec) => spec instanceof FsFile);
  try {
    const failed = made.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
    await all(ours.map((fd) => (fd ? nonblock(fd) : null)));
    const child = await with_files(files, (descriptors) => {
      const actions = stdio.map((spec, fd): FileAction => {
        if (spec === "pipe") return { op: "dup2", fd: theirs[fd]!, newfd: fd };
        if (spec === "null") {
          return { op: "open", path: "/dev/null", oflag: fd ? O.WRONLY : O.RDONLY, newfd: fd };
        }
        if (spec === "stdout") return { op: "dup2", fd: 1, newfd: fd };
        const file = descriptors.get(spec)!;
        if (file.session !== session) throw new TypeError("the file is from an earlier session");
        return { op: "dup2", fd: file, newfd: fd };
      });
      return session.poller.spawn(() => spawn(session, argv, cwd, env, SPAWN.SETSIGDEF, actions));
    });
    return { child, stdin: ours[0] ?? null, stdout: ours[1] ?? null, stderr: ours[2] ?? null };
  } catch (error) {
    await close_all(ours);
    throw error;
  } finally {
    await close_all(theirs);
  }
}

/**
 * Spawns a process on a new pseudoterminal of the given size. The process
 * leads a new session and opens the terminal as its standard input, which
 * makes it the controlling terminal, then duplicates it onto standard
 * output and error. Only the host's side of the terminal is nonblocking.
 */
export async function spawn_terminal(
  session: GuestSession,
  argv: readonly string[],
  cwd: string,
  env: readonly string[],
  size: TerminalSize,
): Promise<SpawnedTerminal> {
  const terminal = await openat(session, "/dev/ptmx", O.RDWR | O.NOCTTY | O.CLOEXEC, 0);
  try {
    // Sized before the process can ask.
    const [number] = await all([
      terminal_number(terminal),
      unlock_terminal(terminal),
      set_window_size(terminal, size.rows, size.columns),
      nonblock(terminal),
    ] as const);
    const child = await session.poller.spawn(() =>
      spawn(session, argv, cwd, env, SPAWN.SETSID | SPAWN.SETSIGDEF, [
        { op: "open", path: `/dev/pts/${number}`, oflag: O.RDWR, newfd: 0 },
        { op: "dup2", fd: 0, newfd: 1 },
        { op: "dup2", fd: 0, newfd: 2 },
      ]),
    );
    return { child, terminal };
  } catch (error) {
    await terminal.close().catch(() => {});
    throw error;
  }
}

export type ChildProcessInit = {
  session: GuestSession;
  signal?: AbortSignal;
} & (SpawnedStdio | SpawnedTerminal);

// A host end of a pipe or terminal, read and written through the session's
// poller. It counts the calls in flight, and closing it first cancels them
// with the poller, then waits for every one to settle, so none reaches a
// file that reused the descriptor's number. No call starts once closing has
// begun.
class HostEnd {
  readonly fd: GuestFd;
  readonly #session: GuestSession;
  #pending = 0;
  #idle?: PromiseWithResolvers<void>;
  #close?: Promise<void>;

  constructor(session: GuestSession, fd: GuestFd) {
    this.#session = session;
    this.fd = fd;
  }

  /** Closing has begun: calls in flight were cancelled, not failed. */
  get closing(): boolean {
    return this.#close !== undefined;
  }

  call<T>(op: (fd: GuestFd) => Promise<T>): Promise<T> {
    if (this.#close) return Promise.reject(new SystemError(E.BADF));
    this.#pending++;
    let result: Promise<T>;
    try {
      result = op(this.fd);
    } catch (error) {
      result = Promise.reject(error);
    }
    return result.finally(() => {
      if (--this.#pending === 0) this.#idle?.resolve();
    });
  }

  read(capacity: number): Promise<Uint8Array> {
    return this.call((fd) => this.#session.poller.read(fd, capacity));
  }

  write(data: Uint8Array): Promise<number> {
    return this.call((fd) => this.#session.poller.write(fd, data));
  }

  close(): Promise<void> {
    return (this.#close ??= (async () => {
      this.#session.poller.cancel(this.fd);
      while (this.#pending > 0) {
        this.#idle = Promise.withResolvers();
        await this.#idle.promise;
      }
      await this.fd.close();
    })());
  }
}

const ended = () => new ReadableStream<Uint8Array>({ start: (controller) => controller.close() });

// A stdin that is not a pipe has nothing behind the stream: closing it does
// nothing, not even to a file given as stdin, and writing is a mistake.
const unpiped_input = () =>
  new WritableStream<Uint8Array>({
    write() {
      throw new TypeError("the process's stdin is not a pipe");
    },
  });

/**
 * A guest process started by `guest.spawn`.
 *
 * `stdin` is a `WritableStream`, `stdout` and `stderr` are
 * `ReadableStream`s, and `status` resolves when the process exits.
 * `close()` kills it and waits for it to be reaped, and so does the end of
 * an `await using` scope.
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
   * stops writes. Write `\x04`, the Ctrl-D a user would type, instead. If
   * the process's stdin is not a pipe, writes reject with a `TypeError`, and
   * closing it does nothing: an `FsFile` given as stdin stays open, and the
   * process's input is unchanged.
   *
   * Writes are buffered on the host side, so filling stdin before reading
   * stdout does not deadlock, even once the guest's pipe is full. Once more
   * than 1 MiB is buffered, writes wait for the guest to catch up, so a
   * fast producer cannot exhaust host memory.
   *
   * A pipe closes when the process exits, and later writes reject with
   * `EPIPE`.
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
   * `new Response(process.stdout).text()` collects the whole output.
   * Iterate the stream to handle output as it arrives. Empty if standard
   * output is not a pipe.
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
  /**
   * The process's standard error, as a `ReadableStream<Uint8Array>`. Empty
   * for a terminal process, whose standard error goes to `stdout`, and if
   * standard error is not a pipe.
   */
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

  readonly #child: TrackedChild;
  readonly #ends: HostEnd[];
  readonly #terminal: HostEnd | null;
  readonly #stdin: HostEnd | null;
  // The terminal backs both stdin and stdout, so it closes once neither
  // needs it, or when the process is closed.
  #terminal_users = 2;
  // The agent serves concurrent calls on threads of their own, so a resize
  // waits for the one before it: the terminal must end at the latest size.
  #resized: Promise<void> = Promise.resolve();

  #close?: Promise<void>;
  #aborted = false;
  #abort_reason: unknown;
  #remove_abort = () => {};
  #stdin_tail: Promise<void> = Promise.resolve();
  #stdin_buffered = 0;
  #stdin_progress = Promise.withResolvers<void>();
  #stdin_error: unknown = null;
  #stdin_stopped = false;
  // Set once the guest has reaped the process, after which its pid is not
  // ours to signal.
  #reaped = false;

  constructor(init: ChildProcessInit) {
    const { session, child, signal } = init;
    this.pid = child.pid;
    this.#child = child;
    const end = (fd: GuestFd | null) => (fd ? new HostEnd(session, fd) : null);
    this.terminal = "terminal" in init;
    if ("terminal" in init) {
      const terminal = new HostEnd(session, init.terminal);
      this.#terminal = terminal;
      this.#stdin = null;
      this.#ends = [terminal];
      this.stdin = this.#input_stream(terminal);
      this.stdout = this.#terminal_stream(terminal);
      this.stderr = ended();
    } else {
      this.#terminal = null;
      const [stdin, stdout, stderr] = [end(init.stdin), end(init.stdout), end(init.stderr)];
      this.#stdin = stdin;
      this.#ends = [stdin, stdout, stderr].filter((end) => end !== null);
      this.stdin = stdin ? this.#input_stream(stdin) : unpiped_input();
      this.stdout = stdout ? this.#output_stream(stdout) : ended();
      this.stderr = stderr ? this.#output_stream(stderr) : ended();
    }
    this.status = this.#wait();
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

  #input_stream(stdin: HostEnd): WritableStream<Uint8Array> {
    const pump = async (data: Uint8Array) => {
      let offset = 0;
      while (!this.#stdin_stopped && offset < data.byteLength) {
        const written = await stdin.write(data.subarray(offset, offset + CHUNK));
        if (written === 0) throw new SystemError(E.IO);
        offset += written;
      }
    };
    return new WritableStream({
      start: (controller) => {
        // A write waiting on backpressure holds off the abort callback until
        // it settles, and it only settles once the guest reads. Close as soon
        // as the stream is aborted so that wait ends.
        controller.signal.addEventListener("abort", () => void this.close().catch(() => {}), {
          once: true,
        });
      },
      write: (chunk) => {
        // A write returns only once the guest pipe accepts the bytes, and the
        // pipe drains through the child and back out via stdout. Awaiting it
        // here would deadlock callers that fill stdin before reading stdout.
        // Buffer host-side and pump in the background; failures surface on
        // the next write or on close.
        if (this.#stdin_error !== null) {
          return Promise.reject(this.#stdin_error);
        }
        // Not slice(), which on a Buffer still shares the caller's memory.
        const data = new Uint8Array(chunk);
        this.#stdin_buffered += data.byteLength;
        this.#stdin_tail = this.#stdin_tail
          .then(() => {
            if (this.#stdin_error !== null) return;
            return pump(data);
          })
          .catch((error) => {
            this.#stdin_error = stdin.closing ? new SystemError(E.PIPE) : error;
          })
          .finally(() => {
            this.#stdin_buffered -= data.byteLength;
            const progress = this.#stdin_progress;
            this.#stdin_progress = Promise.withResolvers();
            progress.resolve();
          });
        return this.#stdin_backpressure();
      },
      // A terminal has no end of input to signal, and closing it would hang
      // up the process. Ending the stream only gives up its use of the fd.
      // Release the terminal before waiting for the pump: if stdout is gone
      // too, closing cancels a write the guest has stopped reading. Input
      // left undelivered then has nowhere to go, so that is no error.
      close: async () => {
        if (this.#terminal) {
          const released = this.#release_terminal();
          await this.#stdin_tail;
          await released;
          if (this.#stdin_error !== null && !stdin.closing) throw this.#stdin_error;
          return;
        }
        await this.#stdin_tail;
        await stdin.close();
        if (this.#stdin_error !== null) throw this.#stdin_error;
      },
      abort: () => this.close(),
    });
  }

  // Chunks drain in order, and a failed pump drains the rest without
  // writing, so this always settles.
  async #stdin_backpressure() {
    while (this.#stdin_buffered > STDIN_BUFFER && this.#stdin_error === null) {
      await this.#stdin_progress.promise;
    }
  }

  // A read that closing cancelled ends the stream: the process was closed,
  // so whatever it still had to say is not wanted.
  #output_stream(end: HostEnd): ReadableStream<Uint8Array> {
    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        let data: Uint8Array;
        try {
          data = await end.read(CHUNK);
        } catch (error) {
          const cancelled = end.closing;
          await end.close().catch(() => {});
          if (cancelled) controller.close();
          else controller.error(error);
          return;
        }
        if (data.byteLength === 0) {
          await end.close();
          controller.close();
        } else {
          controller.enqueue(data);
        }
      },
      cancel: () => end.close(),
    });
  }

  // Reading a terminal fails with EIO once every process has closed its
  // side: that is the terminal's end of file. So does a read after closing.
  #terminal_stream(end: HostEnd): ReadableStream<Uint8Array> {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      return this.#release_terminal();
    };
    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        let data: Uint8Array;
        try {
          data = await end.read(CHUNK);
        } catch (error) {
          const cancelled = end.closing;
          await finish();
          if (cancelled || (error instanceof SystemError && error.code === "EIO")) {
            controller.close();
          } else {
            controller.error(error);
          }
          return;
        }
        if (data.byteLength === 0) {
          await finish();
          controller.close();
        } else {
          controller.enqueue(data);
        }
      },
      cancel: () => finish(),
    });
  }

  async #release_terminal() {
    if (--this.#terminal_users === 0) await this.#terminal!.close();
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
  async resize(size: TerminalSize): Promise<void> {
    const terminal = this.#terminal;
    if (!terminal) throw new TypeError("resize needs a process spawned with `terminal`");
    const { rows, columns } = size;
    const resized = this.#resized.then(async () => {
      if (terminal.closing) return;
      await terminal.call((fd) => set_window_size(fd, rows, columns));
    });
    // A failure is this caller's, not the next one's.
    this.#resized = resized.catch(() => {});
    await resized;
  }

  async #wait(): Promise<CommandStatus> {
    try {
      const { code, status } = await this.#child.status;
      this.#reaped = true;
      // As in Node, so that a caller who never touches stdin, as most don't,
      // leaves nothing open in the guest once the output has been read.
      void this.#stdin?.close().catch(() => {});
      if (this.#aborted) throw this.#abort_reason;
      if (code === CLD.KILLED || code === CLD.DUMPED) {
        const signal = signal_names.get(status) ?? status;
        return { success: false, code: null, signal };
      }
      return { success: status === 0, code: status, signal: null };
    } catch (error) {
      if (this.#aborted) throw this.#abort_reason;
      throw error;
    } finally {
      this.#remove_abort();
    }
  }

  /**
   * Sends a signal, defaulting to `SIGTERM`. `status` then resolves with
   * the signal set.
   *
   * Once `status` has settled, the process has been reaped and its pid may
   * belong to another process, so `kill()` then does nothing.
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
    // Once reaped, the pid may already belong to another process.
    if (this.#reaped) return;
    await this.#child.kill(signal_numbers[signal]);
  }

  // Closing an end cancels its reads and writes in flight, which is what
  // ends a stdin pump the guest has stopped draining, and waits for them,
  // so no call reaches a reused descriptor. Closing the terminal hangs it
  // up, which ends the reads and writes of any other processes on it.
  async #close_all(): Promise<void> {
    this.#remove_abort();
    this.#stdin_stopped = true;
    if (!this.#reaped) await this.#child.kill(SIG.KILL).catch(() => {});
    const closes = await Promise.allSettled(this.#ends.map((end) => end.close()));
    await this.#stdin_tail;
    // The poller reaps a killed process, and fails its status if the
    // session ends first, so this settles.
    await this.status.catch(() => {});
    const failed = closes.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
  }

  /**
   * Kills the process with `SIGKILL` unless it has already been reaped,
   * waits for it to be reaped, and releases its pipes or terminal.
   * Idempotent. `await using` calls it as the scope ends.
   *
   * @example Make sure a process is gone when a scope ends
   * ```ts
   * await using server = await guest.spawn(["httpd", "-f"]);
   * ```
   */
  close(): Promise<void> {
    return (this.#close ??= this.#close_all());
  }

  async [asyncDispose](): Promise<void> {
    await this.close();
  }
}
