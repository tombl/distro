import { vsockDevice, type VsockDevice } from "../devices/vsock.ts";
import type { Machine, MachineExit } from "../machine/boot.ts";
import {
  machinePlugin,
  type MachinePlugin,
  type MachinePluginProvider,
} from "../machine/plugin.ts";
import { MountFlags, ProtocolError, SIG, UnmountFlags } from "./abi.ts";
import {
  create_guest_client,
  type Exec,
  type ExecOptions,
  type FileSystem,
  type GuestClientCapabilities,
  type Mount,
  type Unmount,
} from "./client.ts";
import { GuestSession } from "./conn.ts";
import { platform } from "../platform.ts";
import type { CommandStatus } from "./process.ts";
import { chdir, kill, pivot_root } from "./syscalls.ts";

let agent_initramfs: Promise<Uint8Array<ArrayBuffer>> | undefined;

function load_agent_initramfs() {
  const url = new URL("../../agent.cpio", import.meta.url);
  return (agent_initramfs ??= platform.read(url).catch((error: unknown) => {
    // Let the next boot try again.
    agent_initramfs = undefined;
    throw error;
  }));
}

async function collect(stream: ReadableStream<Uint8Array>, signal?: AbortSignal) {
  const chunks: BlobPart[] = [];
  const sink = new WritableStream<Uint8Array<ArrayBuffer>>({
    write: (chunk) => void chunks.push(chunk),
  });
  await stream.pipeTo(sink, { signal });
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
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
 * that reaches it. Pass it to `bootMachine()` as a plugin, then call
 * {@link GuestAgent.init}.
 */
export interface GuestAgent extends MachinePluginProvider {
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
  /** Starts a process with streaming standard I/O. */
  readonly exec: Exec;
  /** Runs a process and collects its status, stdout, and stderr. */
  run(argv: readonly string[], options?: ExecOptions): Promise<RunResult>;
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
  const plugin: MachinePlugin = {
    async configure(setup) {
      // Add the vsock before loading the agent, so that a failed load closes it.
      setup.devices.add(vsock);
      setup.initramfs.add(await load_agent_initramfs());
    },
  };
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
        return guest;
      } catch (error) {
        guest.disconnect();
        throw error;
      }
    },
    [machinePlugin]: () => plugin,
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
    async run(argv, options) {
      const child = await client.exec(argv, options);
      const [status, stdout, stderr] = await Promise.all([
        child.status,
        // A process left in the background can hold these open after the command
        // has ended, when aborting it does nothing.
        collect(child.stdout, options?.signal),
        collect(child.stderr, options?.signal),
        child.stdin.close(),
      ]);
      return { status, stdout, stderr };
    },
  };
}
