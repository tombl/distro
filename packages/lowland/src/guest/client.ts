// The public API, composed entirely from the syscall table.
// Every operation here reads like the C it replaces; errno-based control
// flow catches SystemError, because exceptions are the errno channel.

import { finishes_before } from "../abort.ts";
import { AT, DT, E, O, parse_dirents, SystemError } from "./abi.ts";
import type { GuestSession } from "./conn.ts";
import {
  CHUNK,
  fchmodat,
  fchownat,
  fstatat64,
  ftruncate64,
  getdents64,
  type GuestFd,
  mkdirat,
  mount,
  openat,
  read,
  readlinkat,
  renameat,
  spawn,
  STDIO_PIPE,
  STDIO_STDIN,
  STDIO_STDOUT,
  symlinkat,
  unlinkat,
  umount2,
  write,
} from "./syscalls.ts";
import {
  type DirEntry,
  type FileInfo,
  FsFile,
  type MkdirOptions,
  open_flags,
  type OpenOptions,
  hold_descriptor,
  stat_to_info,
  type WriteFileOptions,
} from "./file.ts";
import { ChildProcess, open_terminal, type StdioSpec, type TerminalSize } from "./process.ts";

/** Data that can be written to a guest file: bytes, a `Blob`, or a stream of bytes. */
export type FileData = Uint8Array | Blob | ReadableStream<Uint8Array>;

/** Options for `spawn()`. */
export interface SpawnOptions {
  /** Working directory for the process. Defaults to `/`. */
  cwd?: string;
  /**
   * Environment for the process, merged over the defaults of
   * `PATH=/bin:/usr/bin:/sbin:/usr/sbin`, `HOME=/root`, and
   * `TMPDIR=/tmp`. Only the variables being changed need to be set.
   */
  env?: Readonly<Record<string, string>>;
  /**
   * Aborting kills the process, and `status` rejects with the abort reason.
   * If the process has not started yet, it never does, and the call rejects.
   *
   * @example Give a command a time budget
   * ```ts
   * const process = await guest.spawn(["sleep", "30"], {
   *   signal: AbortSignal.timeout(1000),
   * });
   * try {
   *   await process.status;
   * } catch {
   *   console.log("the command ran out of time");
   * }
   * ```
   */
  signal?: AbortSignal;
  /**
   * Runs the process on a new guest pseudoterminal of this size, or 24 rows
   * by 80 columns for `true`, instead of on pipes. The process leads a new
   * session with the terminal as its controlling terminal, so shells enable
   * job control, `isatty` holds, and control characters written to `stdin`
   * reach the line discipline: `\x03` interrupts the foreground job and
   * `\x1a` suspends it. `ChildProcess.resize` changes the size later.
   *
   * @example Run an interactive shell
   * ```ts
   * const shell = await guest.spawn(["sh"], { terminal: { rows: 24, columns: 80 } });
   * void shell.stdout.pipeTo(output);
   * const input = shell.stdin.getWriter();
   * await input.write(new TextEncoder().encode("tty\n"));
   * ```
   *
   * A terminal is shorthand for standard descriptors of its own, so it
   * cannot be combined with `stdio`.
   */
  terminal?: boolean | TerminalSize;
  /**
   * What the process's standard input, output, and error are connected to.
   * Each defaults to `"pipe"`, a pipe to the matching `ChildProcess` stream.
   * `"null"` is `/dev/null`, `"stdout"` sends standard error wherever
   * standard output goes, like `2>&1`, and an `FsFile` from `guest.fs.open`
   * connects that guest file, which the process shares with you, offset and
   * all. A stream whose descriptor is not a pipe has nothing behind it:
   * `stdout` and `stderr` are empty, writes to `stdin` reject, and closing
   * `stdin` does nothing, neither closing the file nor ending the process's
   * input.
   *
   * The process gets its own reference to a file, so you can close the
   * `FsFile` once `spawn` resolves.
   *
   * @example Collect errors with the output, with no input
   * ```ts
   * const build = await guest.run(["make"], { stdio: ["null", "pipe", "stdout"] });
   * console.log(new TextDecoder().decode(build.stdout));
   * ```
   *
   * @example Redirect a command to and from guest files
   * ```ts
   * await using input = await guest.fs.open("/tmp/in.txt");
   * await using output = await guest.fs.open("/tmp/out.txt", {
   *   write: true,
   *   create: true,
   *   truncate: true,
   * });
   * const sorted = await guest.spawn(["sort"], { stdio: [input, output, "pipe"] });
   * await sorted.status;
   * ```
   */
  stdio?: readonly [Exclude<StdioSpec, "stdout">, Exclude<StdioSpec, "stdout">, StdioSpec];
}

/** Options for `run()`: those of `spawn()`, plus the command's input. */
export interface RunOptions extends SpawnOptions {
  /**
   * What the command reads on standard input, as text or as data, after
   * which its input ends. Without it, the input ends at once. It needs
   * standard input to be a pipe.
   */
  input?: FileData | string;
}

/**
 * File operations in the guest, available as `guest.fs`.
 *
 * Paths are guest paths. A failed operation rejects with a `SystemError`
 * carrying the errno code — for example `"ENOENT"` when a path does not
 * exist.
 */
export interface FileSystem {
  /** Reads the whole file into memory. */
  readFile(path: string, options?: { signal?: AbortSignal }): Promise<Uint8Array>;
  /** Reads the whole file as UTF-8 text. Throws on invalid UTF-8. */
  readTextFile(path: string, options?: { signal?: AbortSignal }): Promise<string>;
  /**
   * Writes data to a file, creating or truncating it by default. Accepts
   * bytes, a `Blob`, or a `ReadableStream` — streaming is the way to move
   * large data into the guest without buffering it all on the host.
   *
   * @example Copy a download straight into the guest
   * ```ts
   * const response = await fetch("https://example.com/big.tar.gz");
   * await guest.fs.writeFile("/tmp/big.tar.gz", response.body!);
   * ```
   */
  writeFile(path: string, data: FileData, options?: WriteFileOptions): Promise<void>;
  /** Writes text, or a stream of text, as UTF-8. */
  writeTextFile(
    path: string,
    data: string | ReadableStream<string>,
    options?: WriteFileOptions,
  ): Promise<void>;
  /**
   * Iterates the entries of a directory.
   *
   * @example List a directory
   * ```ts
   * for await (const entry of guest.fs.readDir("/bin")) {
   *   if (entry.isFile) console.log(entry.name);
   * }
   * ```
   */
  readDir(path: string): AsyncIterable<DirEntry>;
  /**
   * Returns the file's metadata, following symlinks. Rejects with a
   * `SystemError` whose code is `"ENOENT"` if the path does not exist.
   *
   * @example Check whether a path exists
   * ```ts
   * try {
   *   await guest.fs.stat("/tmp/maybe");
   *   console.log("it exists");
   * } catch (error) {
   *   if (error instanceof SystemError && error.code === "ENOENT") {
   *     console.log("it does not");
   *   } else {
   *     throw error;
   *   }
   * }
   * ```
   */
  stat(path: string): Promise<FileInfo>;
  /** Like `stat`, but does not follow the final symlink. */
  lstat(path: string): Promise<FileInfo>;
  /**
   * Creates a directory. With `recursive: true`, creates missing parents
   * and does not fail if the directory already exists.
   */
  mkdir(path: string, options?: MkdirOptions): Promise<void>;
  /**
   * Removes a file or an empty directory. With `recursive: true`, removes a
   * directory and everything in it.
   */
  remove(path: string, options?: { recursive?: boolean }): Promise<void>;
  /** Renames or moves a file or directory. */
  rename(from: string, to: string): Promise<void>;
  /** Copies a file's contents. */
  copyFile(from: string, to: string): Promise<void>;
  /** Resolves symlinks and returns the canonical path. */
  realPath(path: string): Promise<string>;
  /** Returns the target of a symlink. */
  readLink(path: string): Promise<string>;
  /** Creates a symlink at `path` pointing at `target`. */
  symlink(target: string, path: string): Promise<void>;
  /** Changes a file's permission bits. */
  chmod(path: string, mode: number): Promise<void>;
  /** Changes a file's owner and group. */
  chown(path: string, uid: number, gid: number): Promise<void>;
  /** Truncates a file to `length` bytes, defaulting to empty. */
  truncate(path: string, length?: number): Promise<void>;
  /**
   * Opens a file for incremental or random-access I/O. The whole-file
   * methods above are simpler when you do not need either.
   *
   * @example Read and write at arbitrary offsets
   * ```ts
   * await using file = await guest.fs.open("/tmp/data.bin", {
   *   read: true,
   *   write: true,
   *   create: true,
   * });
   * await file.write(new Uint8Array([1, 2, 3]));
   * await file.seek(0, SeekMode.Start);
   * const buffer = new Uint8Array(3);
   * await file.read(buffer);
   * console.log(buffer); // [1, 2, 3]
   * ```
   */
  open(path: string, options?: OpenOptions): Promise<FsFile>;
}

export interface MountOptions {
  /** Filesystem type, such as `virtiofs`, `ext4`, or `tmpfs`. Omit for bind mounts. */
  type?: string;
  /** Linux mount flags. */
  flags?: number;
  /** Optional filesystem-specific mount data. */
  data?: string;
}

export type Mount = (
  source: string | null,
  target: string,
  options?: MountOptions,
) => Promise<void>;

export type Unmount = (target: string, options?: { flags?: number }) => Promise<void>;

export interface GuestClientCapabilities {
  readonly fs: FileSystem;
  spawn(argv: readonly string[], options?: SpawnOptions): Promise<ChildProcess>;
  readonly mount: Mount;
  readonly unmount: Unmount;
}

// A process may hold up to four blocked lanes (reap, stdout, stderr, one
// stdin write), so this cap keeps worst-case process traffic to half the
// 64-lane pool and everything else - notably the kill that unblocks a stuck
// pipe read - can always get a lane.
const MAX_PROCESSES = 8;

function stdio_of(options: SpawnOptions): readonly StdioSpec[] {
  if (options.stdio && options.terminal) {
    throw new TypeError("spawn cannot combine `terminal` and `stdio`");
  }
  const { stdio = ["pipe", "pipe", "pipe"] } = options;
  if (!Array.isArray(stdio) || stdio.length !== 3) {
    throw new TypeError("spawn `stdio` must have three entries");
  }
  for (const [fd, spec] of stdio.entries()) {
    if (spec === "pipe" || spec === "null" || spec instanceof FsFile) continue;
    if (spec === "stdout" && fd === 2) continue;
    throw new TypeError(`spawn \`stdio[${fd}]\` cannot be ${String(spec)}`);
  }
  return stdio;
}

export function byte_stream(data: FileData): ReadableStream<Uint8Array> {
  if (data instanceof ReadableStream) return data;
  if (data instanceof Blob) return data.stream();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  });
}

async function write_all(fd: GuestFd, data: Uint8Array, signal?: AbortSignal) {
  let offset = 0;
  while (offset < data.byteLength) {
    signal?.throwIfAborted();
    const written = await write(fd, data.subarray(offset, offset + CHUNK));
    if (written === 0) throw new SystemError(E.IO, { syscall: "write" });
    offset += written;
  }
}

/** Runs `use`, then closes `fd`. If both fail, throws the error from `use`. */
async function closing<T>(fd: GuestFd, use: () => Promise<T>): Promise<T> {
  let result: T;
  try {
    result = await use();
  } catch (error) {
    await fd.close().catch(() => {});
    throw error;
  }
  await fd.close();
  return result;
}

function* prefixes(path: string): Generator<string> {
  const parts = path.split("/");
  let accumulated = "";
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (part === "") {
      if (i === 0) accumulated = "/"; // absolute path root
      continue;
    }
    accumulated =
      accumulated === "" || accumulated === "/" ? accumulated + part : `${accumulated}/${part}`;
    yield accumulated;
  }
}

class GuestClient {
  readonly #session: GuestSession;
  #processes = 0;
  #process_waiters: (() => void)[] = [];

  constructor(session: GuestSession) {
    this.#session = session;
  }

  async mount(source: string | null, target: string, options: MountOptions = {}) {
    await mount(
      this.#session,
      source,
      target,
      options.type ?? null,
      options.flags ?? 0,
      options.data ?? null,
    );
  }

  async unmount(target: string, options: { flags?: number } = {}) {
    await umount2(this.#session, target, options.flags ?? 0);
  }

  async readFile(path: string, options: { signal?: AbortSignal } = {}) {
    const session = this.#session;
    options.signal?.throwIfAborted();
    const fd = await openat(session, path, O.RDONLY, 0);
    return closing(fd, async () => {
      const chunks: Uint8Array[] = [];
      let length = 0;
      for (;;) {
        options.signal?.throwIfAborted();
        const data = await read(fd, CHUNK);
        if (data.byteLength === 0) break;
        chunks.push(data);
        length += data.byteLength;
      }
      const result = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        result.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return result;
    });
  }

  async readTextFile(path: string, options: { signal?: AbortSignal } = {}) {
    return new TextDecoder("utf-8", { fatal: true }).decode(await this.readFile(path, options));
  }

  async writeFile(path: string, data: FileData, options: WriteFileOptions = {}) {
    const session = this.#session;
    options.signal?.throwIfAborted();
    let flags = O.WRONLY;
    if (options.create ?? true) flags |= O.CREAT;
    if (options.createNew) flags |= O.CREAT | O.EXCL;
    if (options.append) flags |= O.APPEND;
    else flags |= O.TRUNC;
    const fd = await openat(session, path, flags, options.mode ?? 0o666);
    // The data may never come, so waiting for it ends with the session too.
    const signal = options.signal
      ? AbortSignal.any([session.ended, options.signal])
      : session.ended;
    await closing(fd, async () => {
      const reader = byte_stream(data).getReader();
      const abort = () => void reader.cancel(signal.reason).catch(() => {});
      signal.addEventListener("abort", abort, { once: true });
      try {
        if (signal.aborted) abort();
        for (;;) {
          signal.throwIfAborted();
          const { value, done } = await reader.read();
          if (done) break;
          await write_all(fd, value, signal);
        }
        // A cancelled reader resolves `done`; ensure abort still rejects.
        signal.throwIfAborted();
      } catch (error) {
        await reader.cancel(error).catch(() => {});
        signal.throwIfAborted();
        throw error;
      } finally {
        signal.removeEventListener("abort", abort);
        reader.releaseLock();
      }
    });
  }

  writeTextFile(
    path: string,
    data: string | ReadableStream<string>,
    options: WriteFileOptions = {},
  ) {
    const bytes =
      typeof data === "string"
        ? new TextEncoder().encode(data)
        : data.pipeThrough(new TextEncoderStream());
    return this.writeFile(path, bytes, options);
  }

  async *readDir(path: string): AsyncIterable<DirEntry> {
    const session = this.#session;
    const fd = await openat(session, path, O.RDONLY | O.DIRECTORY, 0);
    try {
      for (;;) {
        const buffer = await getdents64(fd, CHUNK);
        if (buffer.byteLength === 0) break;
        for (const { name, dtype } of parse_dirents(buffer)) {
          yield {
            name,
            isFile: dtype === DT.REG,
            isDirectory: dtype === DT.DIR,
            isSymlink: dtype === DT.LNK,
          };
        }
      }
    } finally {
      await fd.close();
    }
  }

  async stat(path: string) {
    return stat_to_info(await fstatat64(this.#session, path, 0));
  }

  async lstat(path: string) {
    return stat_to_info(await fstatat64(this.#session, path, AT.SYMLINK_NOFOLLOW));
  }

  async mkdir(path: string, options: MkdirOptions = {}) {
    const session = this.#session;
    const mode = options.mode ?? 0o777;
    if (!options.recursive) {
      await mkdirat(session, path, mode);
      return;
    }
    for (const prefix of prefixes(path)) {
      try {
        await mkdirat(session, prefix, mode);
      } catch (error) {
        if (!(error instanceof SystemError && error.code === "EEXIST")) throw error;
        const info = await fstatat64(session, prefix, 0);
        if (!stat_to_info(info).isDirectory) {
          throw new SystemError(E.NOTDIR, { syscall: "mkdir", path: prefix });
        }
      }
    }
  }

  async remove(path: string, options: { recursive?: boolean } = {}) {
    // With a slash after it, a symlink stands for the directory it points to,
    // and that directory would be emptied. `rm -r` in the guest ignores it too.
    if (options.recursive) return this.#remove_recursive(path.replace(/(?<=.)\/+$/, ""));
    await this.#unlink(this.#session, path);
  }

  async #unlink(session: GuestSession, path: string) {
    try {
      await unlinkat(session, path, 0);
    } catch (error) {
      if (!(error instanceof SystemError && (error.code === "EISDIR" || error.code === "EPERM")))
        throw error;
      await unlinkat(session, path, AT.REMOVEDIR);
    }
  }

  async #remove_recursive(path: string) {
    const info = await this.lstat(path);
    const session = this.#session;
    if (!info.isDirectory) {
      await this.#unlink(session, path);
      return;
    }
    const names: string[] = [];
    for await (const entry of this.readDir(path)) names.push(entry.name);
    for (const name of names) await this.#remove_recursive(`${path}/${name}`);
    await unlinkat(session, path, AT.REMOVEDIR);
  }

  async rename(from: string, to: string) {
    await renameat(this.#session, from, to);
  }

  async copyFile(from: string, to: string) {
    const session = this.#session;
    const src = await this.stat(from);
    let dst: FileInfo | null = null;
    try {
      dst = await this.stat(to);
    } catch (error) {
      if (!(error instanceof SystemError && error.code === "ENOENT")) throw error;
    }
    if (dst && dst.dev === src.dev && dst.ino === src.ino) {
      throw new SystemError(E.INVAL, { syscall: "copy", path: from, dest: to });
    }
    const src_fd = await openat(session, from, O.RDONLY, 0);
    await closing(src_fd, async () => {
      const dst_fd = await openat(session, to, O.WRONLY | O.CREAT, 0o666);
      await closing(dst_fd, async () => {
        await ftruncate64(dst_fd, 0n);
        for (;;) {
          const data = await read(src_fd, CHUNK);
          if (data.byteLength === 0) break;
          await write_all(dst_fd, data);
        }
      });
    });
  }

  async realPath(path: string) {
    const session = this.#session;
    const fd = await openat(session, path, O.PATH, 0);
    return closing(fd, async () => {
      const target = await readlinkat(session, `/proc/self/fd/${fd.fd}`, 4096);
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(target);
    });
  }

  async readLink(path: string) {
    const target = await readlinkat(this.#session, path, 4096);
    if (target.byteLength === 4096)
      throw new SystemError(E.NAMETOOLONG, { syscall: "readlink", path });
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(target);
  }

  async symlink(target: string, path: string) {
    await symlinkat(this.#session, target, path);
  }

  async chmod(path: string, mode: number) {
    await fchmodat(this.#session, path, mode);
  }

  async chown(path: string, uid: number, gid: number) {
    await fchownat(this.#session, path, uid, gid);
  }

  async truncate(path: string, length = 0) {
    const session = this.#session;
    const fd = await openat(session, path, O.WRONLY, 0);
    await closing(fd, async () => {
      await ftruncate64(fd, BigInt(length));
    });
  }

  async open(path: string, options: OpenOptions = {}) {
    const session = this.#session;
    return new FsFile(await openat(session, path, open_flags(options), options.mode ?? 0o666));
  }

  #acquire_process_slot(): Promise<() => void> {
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const waiter = this.#process_waiters.shift();
      if (waiter) waiter();
      else this.#processes--;
    };
    if (this.#processes < MAX_PROCESSES) {
      this.#processes++;
      return Promise.resolve(release);
    }
    return new Promise((resolve) => this.#process_waiters.push(() => resolve(release)));
  }

  async spawn(argv: readonly string[], options: SpawnOptions = {}) {
    if (!argv.length) throw new TypeError("spawn argv must not be empty");
    const stdio = stdio_of(options);
    const session = this.#session;
    options.signal?.throwIfAborted();
    const environment = {
      PATH: "/bin:/usr/bin:/sbin:/usr/sbin",
      HOME: "/root",
      TMPDIR: "/tmp",
      ...options.env,
    };
    const env = Object.entries(environment).map(([key, value]) => `${key}=${value}`);
    // Once the process exists, it has descriptors of its own.
    const started = Promise.withResolvers<void>();
    let null_device: GuestFd | undefined;
    let terminal: Awaited<ReturnType<typeof open_terminal>> | undefined;
    let release: (() => void) | undefined;
    try {
      const files = stdio.map((spec) =>
        spec instanceof FsFile ? hold_descriptor(spec, started.promise) : null,
      );
      if (files.some((fd) => fd && fd.session !== session)) {
        throw new TypeError("the file is from an earlier session");
      }
      const slot = this.#acquire_process_slot();
      if (options.signal && !(await finishes_before(options.signal, slot))) {
        void slot.then((release) => release());
        throw options.signal.reason;
      }
      release = await slot;
      if (stdio.includes("null")) {
        null_device = await openat(session, "/dev/null", O.RDWR, 0);
      }
      if (options.terminal) {
        const size = options.terminal === true ? { rows: 24, columns: 80 } : options.terminal;
        terminal = await open_terminal(session, size);
      }
      const fds = stdio.map((spec, i) => {
        if (terminal) return STDIO_STDIN;
        if (spec === "pipe") return STDIO_PIPE;
        if (spec === "stdout") return STDIO_STDOUT;
        return files[i] ?? null_device!;
      });
      const spawned = await spawn(
        session,
        argv,
        options.cwd ?? "/",
        env,
        fds,
        terminal?.path ?? "",
      );
      return new ChildProcess({
        session,
        ...spawned,
        terminal: terminal?.fd,
        signal: options.signal,
        release,
      });
    } catch (error) {
      terminal?.fd.close().catch(() => {});
      release?.();
      throw error;
    } finally {
      started.resolve();
      null_device?.close().catch(() => {});
    }
  }
}

export function create_guest_client(session: GuestSession): GuestClientCapabilities {
  const client = new GuestClient(session);
  return {
    fs: {
      readFile: client.readFile.bind(client),
      readTextFile: client.readTextFile.bind(client),
      writeFile: client.writeFile.bind(client),
      writeTextFile: client.writeTextFile.bind(client),
      readDir: client.readDir.bind(client),
      stat: client.stat.bind(client),
      lstat: client.lstat.bind(client),
      mkdir: client.mkdir.bind(client),
      remove: client.remove.bind(client),
      rename: client.rename.bind(client),
      copyFile: client.copyFile.bind(client),
      realPath: client.realPath.bind(client),
      readLink: client.readLink.bind(client),
      symlink: client.symlink.bind(client),
      chmod: client.chmod.bind(client),
      chown: client.chown.bind(client),
      truncate: client.truncate.bind(client),
      open: client.open.bind(client),
    },
    spawn: client.spawn.bind(client),
    mount: client.mount.bind(client),
    unmount: client.unmount.bind(client),
  };
}
