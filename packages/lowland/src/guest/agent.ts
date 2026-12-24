// SPDX-License-Identifier: MIT

import { vsockDevice, type VsockDevice } from "../devices/index.ts";
import type { Machine, MachineExit, VirtioDevice } from "../machine/index.ts";
import { MountFlags, ProtocolError, SIG, UnmountFlags } from "./abi.ts";
import { GuestSession } from "./conn.ts";
import { chdir, pivot_root, signal_init } from "./syscalls.ts";
import {
  create_guest_client,
  byte_stream,
  type RunOptions,
  type SpawnOptions,
  type FileSystem,
  type Mount,
  type Unmount,
} from "./client.ts";
import { check_agent_initramfs } from "./agent-initramfs.ts";
import { platform } from "../internal/asset.ts";
import { link_disks } from "./disks.ts";
import type { ChildProcess, CommandStatus } from "./process.ts";
import { closing } from "../internal/disposal.ts";

let agent_initramfs: Promise<Uint8Array<ArrayBuffer>> | undefined;

async function read_agent_initramfs() {
  const url = new URL("../../assets/agent.cpio", import.meta.url);
  const asset = await platform.load_asset(url);
  check_agent_initramfs(url, asset);
  return asset.bytes;
}

function load_agent_initramfs() {
  if (!agent_initramfs) {
    agent_initramfs = read_agent_initramfs();
    // A failed load must not poison later machines.
    agent_initramfs.catch(() => (agent_initramfs = undefined));
  }
  return agent_initramfs;
}

async function collect(stream: ReadableStream<Uint8Array>) {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The collected result of a guest command. Nonzero exit status does not reject `run()`. */
export interface RunResult {
  readonly status: CommandStatus;
  readonly stdout: Uint8Array<ArrayBuffer>;
  readonly stderr: Uint8Array<ArrayBuffer>;
}

/** Options for {@link Guest.shutdown} and {@link Guest.reboot}. */
export interface PowerOptions {
  /**
   * Time to finish before the machine is killed, in milliseconds. Defaults to
   * 30 000. `Infinity` waits as long as it takes.
   */
  timeoutMs?: number;
}

/** The agent initramfs and its vsock transport. Attach this device once per machine. */
export interface GuestAgent extends VirtioDevice {
  /** Shared with the application. Ports 1024 and 1025 belong to the agent. */
  readonly vsock: VsockDevice;
  /**
   * Wait up to 30 seconds for the agent, leaving the filesystem as it is.
   * After disconnecting, use this again to start a fresh session.
   */
  connect(machine: Machine): Promise<Guest>;
  /**
   * Connect on a fresh boot, mount proc, sysfs and devpts, and link each disk
   * that has a serial at `/dev/disk/by-id/virtio-<serial>`. Rejects if two
   * disks have the same serial. Also links `/dev/fd`, `/dev/stdin`,
   * `/dev/stdout` and `/dev/stderr`. Call once per boot.
   */
  init(machine: Machine): Promise<Guest>;
}

/** A session owns its commands and open descriptors. Only one session can be active. */
export interface Guest {
  /** End this session and kill its commands. The machine and its mounts remain. */
  disconnect(): void;
  /** Ask PID 1 to stop, sync and unmount filesystems, then power off. */
  shutdown(options?: PowerOptions): Promise<MachineExit>;
  /** Ask PID 1 to reboot. The machine exits and the application can boot another. */
  reboot(options?: PowerOptions): Promise<MachineExit>;
  /**
   * Move /dev, /sys and /proc into an existing mount and make it the guest root.
   * Provide those three directories in the image. Do this before starting commands
   * or opening files, since existing descriptors keep referring to the old tree.
   */
  enterRoot(path: string): Promise<void>;
  /** Access files and directories in the current guest. */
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
  /** Mount a device, filesystem or directory at a path in the guest. */
  readonly mount: Mount;
  /** Unmount a filesystem at a path in the guest. */
  readonly unmount: Unmount;
}

/** Names shells and scripts use for a process's own files, which devtmpfs lacks. */
const STANDARD_FILES = [
  ["/dev/fd", "/proc/self/fd"],
  ["/dev/stdin", "/proc/self/fd/0"],
  ["/dev/stdout", "/proc/self/fd/1"],
  ["/dev/stderr", "/proc/self/fd/2"],
] as const;

async function connect_session(vsock: VsockDevice, exited: AbortSignal) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(new Error("guest agent did not become ready")), 30_000);
  const signal = AbortSignal.any([exited, stop.signal]);
  try {
    for (;;) {
      signal.throwIfAborted();
      try {
        return await GuestSession.connect(vsock, { signal, timeoutMs: 1000 });
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof ProtocolError) throw error;
        // The kernel may still be booting or the previous session tearing down.
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
  } finally {
    clearTimeout(timer);
  }
}

/** Include this record in bootMachine's devices. Pass an existing vsock to share it. */
export function guestAgent(vsock = vsockDevice()): GuestAgent {
  // Observe exit once, even across many connections to the same boot.
  const exited = new AbortController();
  let owner: Machine | undefined;
  let active: GuestSession | undefined;
  let connecting = false;
  async function connect(machine: Machine) {
    if (connecting || (active && !active.dead)) throw new Error("guest session already active");
    if (!owner) {
      owner = machine;
      void machine.exited.then((exit) =>
        exited.abort(
          exit.reason === "crash"
            ? exit.error
            : new Error(`machine ended (${exit.reason}) before guest agent became ready`),
        ),
      );
    } else if (owner !== machine) {
      throw new Error("guest agent belongs to another machine");
    }
    connecting = true;
    try {
      active = await connect_session(vsock, exited.signal);
      return guest_session(active, machine);
    } finally {
      connecting = false;
    }
  }
  return {
    virtio: vsock.virtio,
    vsock,
    initramfs: [load_agent_initramfs()],
    connect,
    async init(machine) {
      const guest = await connect(machine);
      const mounted: string[] = [];
      try {
        for (const [type, path] of [
          ["proc", "/proc"],
          ["sysfs", "/sys"],
          ["devpts", "/dev/pts"],
        ] as const) {
          await guest.fs.mkdir(path, { recursive: true });
          await guest.mount(type, path, { type });
          mounted.push(path);
        }
        await link_disks(guest.fs);
        for (const [path, target] of STANDARD_FILES) await guest.fs.symlink(target, path);
        return guest;
      } catch (error) {
        for (const path of mounted.reverse()) await guest.unmount(path).catch(() => {});
        guest.disconnect();
        throw error;
      }
    },
  };
}

/** The longest delay a timer takes, 24 days. It fires at once for a longer one. */
const MAX_TIMER_MS = 2 ** 31 - 1;

async function enter_root(
  session: GuestSession,
  client: ReturnType<typeof create_guest_client>,
  path: string,
) {
  // Move proc last. Until then /proc/self/fd lets mount follow exactly the
  // directory openat2 resolved relative to the new root, including symlinks.
  const moved: { from: string; to: string }[] = [];
  try {
    for (const from of ["/dev", "/sys", "/proc"]) {
      await closing(await client.open_directory_in(path, from), async (directory) => {
        const target = `/proc/self/fd/${directory.fd}`;
        const to = await client.fs.readLink(target);
        await client.mount(from, target, { flags: MountFlags.MOVE });
        moved.push({ from, to });
      });
    }
    await chdir(session, path);
    await pivot_root(session, ".", ".");
  } catch (error) {
    await chdir(session, "/").catch(() => {});
    for (const { from, to } of moved.reverse()) {
      await client.mount(to, from, { flags: MountFlags.MOVE }).catch(() => {});
    }
    throw error;
  }
  // pivot_root stacked the old root on our cwd. Detach it before leaving it.
  try {
    await client.unmount(".", { flags: UnmountFlags.DETACH });
  } finally {
    await chdir(session, "/");
  }
}

function guest_session(session: GuestSession, machine: Machine): Guest {
  const client = create_guest_client(session);
  let entering = false;
  let power: Promise<MachineExit> | undefined;
  async function request(
    signal: number,
    { timeoutMs = 30_000 }: PowerOptions = {},
  ): Promise<MachineExit> {
    // Serialize competing requests. A failed send leaves PID 1 available.
    while (power) {
      const exit = await power.catch(() => undefined);
      if (exit) return exit;
    }
    const send = async () => {
      if (!(await signal_init(session, signal))) throw new Error("could not signal guest init");
      return machine.exited;
    };
    const timer =
      timeoutMs > MAX_TIMER_MS ? undefined : setTimeout(() => void machine.close(), timeoutMs);
    try {
      power = Promise.race([machine.exited, send()]);
      return await power;
    } finally {
      power = undefined;
      clearTimeout(timer);
    }
  }
  return {
    disconnect: () => session.close(),
    shutdown: (options) => request(SIG.USR2, options),
    reboot: (options) => request(SIG.TERM, options),
    async enterRoot(path) {
      if (entering) throw new Error("already entering a root");
      entering = true;
      try {
        await enter_root(session, client, path);
      } finally {
        entering = false;
      }
    },
    fs: client.fs,
    spawn: client.spawn,
    mount: client.mount,
    unmount: client.unmount,
    async run(argv, options = {}) {
      const { input, ...spawn_options } = options;
      if (input !== undefined && spawn_options.stdio && spawn_options.stdio[0] !== "pipe") {
        throw new TypeError("run `input` needs standard input to be a pipe");
      }
      // Taken before the command starts, so an input that can't be read,
      // such as a locked stream, fails run() before there is a process.
      const reader =
        input === undefined
          ? undefined
          : byte_stream(
              typeof input === "string" ? new TextEncoder().encode(input) : input,
            ).getReader();
      let child: ChildProcess;
      try {
        child = await client.spawn(argv, spawn_options);
      } catch (error) {
        // The input was never read, so it is left as it was.
        reader?.releaseLock();
        throw error;
      }
      // Feeding stops once the command has exited and its output has ended,
      // so an input stream that never ends can't hold up the result.
      const stop = new AbortController();
      // Settles with `value`, or with "stopped" once run() stops feeding. The
      // stop listener goes as soon as `value` settles, so a long input
      // doesn't collect one per chunk.
      const until_stopped = <T>(value: Promise<T>) =>
        new Promise<T | "stopped">((resolve, reject) => {
          if (stop.signal.aborted) {
            // Nobody will look at `value` now, but its failure is no
            // unhandled rejection.
            value.catch(() => {});
            return resolve("stopped");
          }
          const stopped = () => resolve("stopped");
          stop.signal.addEventListener("abort", stopped, { once: true });
          value
            .finally(() => stop.signal.removeEventListener("abort", stopped))
            .then(resolve, reject);
        });
      let input_error: { error: unknown } | undefined;
      const feed = async () => {
        if (!reader) return void (await until_stopped(child.stdin.close()));
        const writer = child.stdin.getWriter();
        try {
          for (;;) {
            const next = await until_stopped(reader.read());
            if (next === "stopped") return;
            if (next.done) break;
            // A command that exits without reading all of it closes the pipe,
            // which is no failure of run().
            const written = writer.write(next.value).then(
              () => true,
              () => false,
            );
            if ((await until_stopped(written)) !== true) return;
          }
        } catch (error) {
          // The input itself failed. Its end still reaches the command as
          // EOF, and run() reports the error once the command has finished.
          input_error = { error };
        } finally {
          // Cancelled and unlocked by the time run() returns, without
          // waiting on the source's own cancel.
          void reader.cancel().catch(() => {});
          reader.releaseLock();
        }
        await until_stopped(writer.close().catch(() => {}));
      };
      // Awaited only once the command has finished: a guest that powers off
      // meanwhile must not leave its rejection unhandled. The stop below
      // ends the feed at once, so the wait is short.
      const feeding = feed();
      feeding.catch(() => {});
      let result: RunResult;
      try {
        const [status, stdout, stderr] = await Promise.all([
          child.status,
          collect(child.stdout),
          collect(child.stderr),
        ]);
        result = { status, stdout, stderr };
      } finally {
        stop.abort();
        await feeding.catch(() => {});
        // Cancelling the poller's pending writes also releases stdin when
        // a descendant kept the read end open without consuming it.
        await child.close().catch(() => {});
      }
      if (input_error) throw input_error.error;
      return result;
    },
  };
}
