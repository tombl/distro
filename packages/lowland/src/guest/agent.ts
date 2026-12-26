import { vsockDevice, type VsockDevice } from "../devices/vsock.ts";
import type { Machine, MachineExit } from "../machine/boot.ts";
import type { VirtioDevice } from "../virtio/index.ts";
import { MountFlags, ProtocolError, SIG, UnmountFlags } from "./abi.ts";
import {
  byte_stream,
  create_guest_client,
  type FileSystem,
  type GuestClientCapabilities,
  type Mount,
  type RunOptions,
  type SpawnOptions,
  type Unmount,
} from "./client.ts";
import { GuestSession } from "./conn.ts";
import { link_disks } from "./disks.ts";
import { platform } from "../platform.ts";
import type { ChildProcess, CommandStatus } from "./process.ts";
import { chdir, kill, pivot_root } from "./syscalls.ts";

let agent_initramfs: Promise<Uint8Array<ArrayBuffer>> | undefined;

function load_agent_initramfs() {
  if (!agent_initramfs) {
    agent_initramfs = platform.read(new URL("../../agent.cpio", import.meta.url));
    // Let the next agent try again. The boot reports the error.
    agent_initramfs.catch(() => (agent_initramfs = undefined));
  }
  return agent_initramfs;
}

async function collect(stream: ReadableStream<Uint8Array>, signal?: AbortSignal) {
  const chunks: BlobPart[] = [];
  const sink = new WritableStream<Uint8Array<ArrayBuffer>>({
    write: (chunk) => void chunks.push(chunk),
  });
  await stream.pipeTo(sink, { signal });
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

/** Writes all of an input to a process, then closes its stdin, also if the input fails. */
async function feed(
  stdin: WritableStream<Uint8Array>,
  reader: ReadableStreamDefaultReader<Uint8Array>,
) {
  const writer = stdin.getWriter();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      // A process may end without reading all of its input.
      const written = await writer.write(value).then(
        () => true,
        () => false,
      );
      if (!written) return;
    }
  } finally {
    await writer.close().catch(() => {});
  }
}

/** The collected result of a guest command. Nonzero exit status does not reject `run()`. */
export interface RunResult {
  readonly status: CommandStatus;
  readonly stdout: Uint8Array;
  readonly stderr: Uint8Array;
}

/** Options for {@link GuestAgent.connect} and {@link GuestAgent.init}. */
export interface ConnectOptions {
  /** Aborting gives up waiting for the agent. */
  signal?: AbortSignal;
}

/** Options for {@link Guest.shutdown} and {@link Guest.reboot}. */
export interface PowerOptions {
  /**
   * Time to finish before the machine is killed, in milliseconds. Defaults to
   * 30 000. `Infinity` waits as long as it takes.
   */
  timeoutMs?: number;
}

/**
 * The guest agent, which runs as PID 1 from an initramfs, and the vsock device
 * that reaches it. Pass it to `bootMachine()` as a device, then call
 * {@link GuestAgent.init}.
 */
export interface GuestAgent extends VirtioDevice {
  /** Shared with the application. Ports 1024 and 1025 belong to the agent. */
  readonly vsock: VsockDevice;
  /**
   * Waits for the agent, leaving the filesystem as it is. Rejects if the
   * machine ends first. After disconnecting, use this again to start a fresh
   * session.
   */
  connect(machine: Machine, options?: ConnectOptions): Promise<Guest>;
  /**
   * Connects on a fresh boot, mounts proc, sysfs, devpts and /dev/shm, and links
   * `/dev/fd`, `/dev/stdin`, `/dev/stdout` and `/dev/stderr`. Call once per
   * boot.
   */
  init(machine: Machine, options?: ConnectOptions): Promise<Guest>;
}

/** A session owns its commands and open files. Only one session can be active. */
export interface Guest {
  /** Ends this session and kills its commands. The machine and its mounts remain. */
  disconnect(): void;
  /**
   * Asks PID 1 to stop every process, unmount the filesystems and power off.
   * Resolves once the machine has ended, with `reason: "kill"` if it ran out of
   * time.
   */
  shutdown(options?: PowerOptions): Promise<MachineExit>;
  /** Like `shutdown()`, but asks for a reboot. The machine ends, and you can boot another. */
  reboot(options?: PowerOptions): Promise<MachineExit>;
  /**
   * Moves /dev, /sys and /proc into an existing mount and makes it the guest's
   * root. The mount needs those three directories. Do this before starting
   * commands or opening files, which would keep referring to the old root.
   */
  enterRoot(path: string): Promise<void>;
  readonly fs: FileSystem;
  /**
   * Starts a program with streaming standard I/O, and resolves to the
   * running process.
   *
   * Pass the argv array exactly as the program should receive it. No shell
   * quotes, splits or expands it. An argument containing spaces is one
   * element. The first element is looked up on the guest's `PATH`. If the
   * program does not exist, the promise rejects with a `SystemError` whose
   * code is `"ENOENT"`.
   *
   * A guest runs a bounded number of processes at once, currently eight.
   * Further calls wait for one to end.
   *
   * @example Run a command and collect its output
   * ```ts
   * const process = await guest.spawn(["uname", "-a"]);
   * console.log(await new Response(process.stdout).text());
   * ```
   *
   * @example Run a shell pipeline
   * ```ts
   * const process = await guest.spawn(["sh", "-c", "echo hello | tr a-z A-Z"]);
   * console.log(await new Response(process.stdout).text());
   * ```
   *
   * @example Run commands in parallel
   * ```ts
   * const [date, uname] = await Promise.all([
   *   guest.spawn(["date"]),
   *   guest.spawn(["uname", "-a"]),
   * ]);
   * console.log(await new Response(date.stdout).text());
   * console.log(await new Response(uname.stdout).text());
   * ```
   */
  spawn(argv: readonly string[], options?: SpawnOptions): Promise<ChildProcess>;
  /**
   * Runs a program and collects its status, stdout, and stderr. A status
   * that is not success does not reject.
   *
   * @example Feed a command its input
   * ```ts
   * const sorted = await guest.run(["sort"], { input: "b\na\n" });
   * console.log(new TextDecoder().decode(sorted.stdout)); // "a\nb\n"
   * ```
   */
  run(argv: readonly string[], options?: RunOptions): Promise<RunResult>;
  readonly mount: Mount;
  readonly unmount: Unmount;
}

export async function connect_session(vsock: VsockDevice, signal: AbortSignal) {
  const aborted = Promise.withResolvers<never>();
  aborted.promise.catch(() => {});
  signal.addEventListener("abort", () => aborted.reject(signal.reason), { once: true });
  for (;;) {
    signal.throwIfAborted();
    const attempt = GuestSession.connect(vsock, { timeoutMs: 1000 });
    try {
      return await Promise.race([attempt, aborted.promise]);
    } catch (error) {
      if (signal.aborted) {
        attempt.then(
          (session) => session.close(),
          () => {},
        );
        throw signal.reason;
      }
      if (error instanceof ProtocolError) throw error;
      // The kernel may still be booting, or the previous session ending.
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

/** Creates the agent for one machine. Pass an existing vsock device to share it. */
export function guestAgent(vsock = vsockDevice()): GuestAgent {
  let connecting = false;
  let active: GuestSession | undefined;

  async function connect(machine: Machine, { signal }: ConnectOptions = {}) {
    if (connecting || (active && !active.dead)) throw new Error("guest session already active");
    const ended = new AbortController();
    void machine.exited.then((exit) =>
      ended.abort(
        exit.reason === "crash"
          ? exit.error
          : new Error("the machine ended before the guest agent was ready"),
      ),
    );
    connecting = true;
    try {
      active = await connect_session(
        vsock,
        signal ? AbortSignal.any([ended.signal, signal]) : ended.signal,
      );
      return guest_session(active, machine);
    } finally {
      connecting = false;
    }
  }

  return {
    virtio: vsock.virtio,
    initramfs: [load_agent_initramfs()],
    vsock,
    connect,
    async init(machine, options) {
      const guest = await connect(machine, options);
      try {
        for (const [type, path] of [
          ["proc", "/proc"],
          ["sysfs", "/sys"],
          ["devpts", "/dev/pts"],
        ] as const) {
          await guest.fs.mkdir(path, { recursive: true });
          await guest.mount(type, path, { type });
        }
        // Where shm_open() keeps its files.
        await guest.fs.mkdir("/dev/shm");
        await guest.mount("tmpfs", "/dev/shm", { type: "tmpfs", data: "mode=1777" });
        await guest.fs.symlink("/proc/self/fd", "/dev/fd");
        for (const [fd, name] of ["stdin", "stdout", "stderr"].entries()) {
          await guest.fs.symlink(`/proc/self/fd/${fd}`, `/dev/${name}`);
        }
        await link_disks(guest.fs);
        return guest;
      } catch (error) {
        guest.disconnect();
        throw error;
      }
    },
  };
}

async function enter_root(session: GuestSession, client: GuestClientCapabilities, path: string) {
  const moved: string[] = [];
  try {
    for (const from of ["/dev", "/sys", "/proc"]) {
      await client.mount(from, path + from, { flags: MountFlags.MOVE });
      moved.push(from);
    }
    await chdir(session, path);
    await pivot_root(session, ".", ".");
  } catch (error) {
    await chdir(session, "/");
    for (const from of moved) await client.mount(path + from, from, { flags: MountFlags.MOVE });
    throw error;
  }
  // The old root is now mounted over the new one, at the working directory.
  await client.unmount(".", { flags: UnmountFlags.DETACH });
  await chdir(session, "/");
}

/** The longest delay a timer takes, 24 days. It fires at once for a longer one. */
const MAX_TIMER_MS = 2 ** 31 - 1;

function guest_session(session: GuestSession, machine: Machine): Guest {
  const client = create_guest_client(session);

  async function signal_init(signal: number, { timeoutMs = 30_000 }: PowerOptions = {}) {
    if (session.dead) throw new Error("guest session closed");
    const timer =
      timeoutMs > MAX_TIMER_MS ? undefined : setTimeout(() => void machine.close(), timeoutMs);
    try {
      // The shutdown may end the session before the reply arrives.
      kill(session, 1, signal).catch(() => {});
      return await machine.exited;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    disconnect: () => session.close(),
    // The signals of BusyBox's poweroff and reboot.
    shutdown: (options) => signal_init(SIG.USR2, options),
    reboot: (options) => signal_init(SIG.TERM, options),
    enterRoot: (path) => enter_root(session, client, path),
    ...client,
    async run(argv, { input = "", ...options } = {}) {
      if (input && options.stdio && options.stdio[0] !== "pipe") {
        throw new TypeError("run `input` needs standard input to be a pipe");
      }
      const data = typeof input === "string" ? new TextEncoder().encode(input) : input;
      // A stream that can't be read fails here, before there is a process.
      const reader = byte_stream(data).getReader();
      let child: ChildProcess;
      try {
        child = await client.spawn(argv, options);
      } catch (error) {
        reader.releaseLock();
        throw error;
      }
      let input_failure: { error: unknown } | undefined;
      feed(child.stdin, reader).catch((error: unknown) => (input_failure = { error }));
      try {
        const [status, stdout, stderr] = await Promise.all([
          child.status,
          collect(child.stdout, options.signal),
          collect(child.stderr, options.signal),
        ]);
        if (input_failure) throw input_failure.error;
        return { status, stdout, stderr };
      } finally {
        // Nobody wants the rest of the input. Closing isn't waited for, as a
        // process left in the background can hold up the last write.
        reader.cancel().catch(() => {});
        reader.releaseLock();
        child.close().catch(() => {});
      }
    },
  };
}
