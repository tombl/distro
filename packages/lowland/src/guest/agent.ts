import { blockDevice } from "../machine/virtio/block.ts";
import { diskStorage, type DiskSource } from "../machine/disk.ts";
import { fileSystemDevice, type FS } from "../machine/virtio/fs.ts";
import { vsockDevice } from "../machine/virtio/vsock.ts";
import type { Machine, MachineExit } from "../machine/index.ts";
import {
  machinePlugin,
  type MachinePlugin,
  type MachinePluginProvider,
  type MachineSetup,
} from "../machine/plugin.ts";
import { E, MountFlags, SIG, SystemError, UnmountFlags } from "./abi.ts";
import {
  create_guest_client,
  type FileData,
  type RunOptions,
  type SpawnOptions,
  type FileSystem,
  type GuestClientCapabilities,
  type Mount as MountCall,
  type Unmount,
} from "./client.ts";
import { check_agent_initramfs } from "./agent-initramfs.ts";
import { platform } from "./platform.ts";
import type { ChildProcess, CommandStatus } from "./process.ts";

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

async function wait_for_guest(client: GuestClientCapabilities, machine: Machine) {
  // Once the machine has ended, its reason is the error, whatever the ping
  // that noticed first says, such as a vsock device that closed under it.
  let ended_error: { error: unknown } | undefined;
  const ended = machine.exited.then((exit) => {
    ended_error = {
      error:
        exit.reason === "crash"
          ? exit.error
          : new Error(`machine ended (${exit.reason}) before guest agent became ready`),
    };
    throw ended_error.error;
  });

  const deadline = performance.now() + 30_000;
  let failure: unknown;
  do {
    try {
      await Promise.race([client.ping(1000), ended]);
      return;
    } catch (error) {
      if (ended_error) throw ended_error.error;
      failure = error;
    }
    await Promise.race([new Promise((resolve) => setTimeout(resolve, 25)), ended]);
  } while (performance.now() < deadline);
  throw new Error("guest agent did not become ready", { cause: failure });
}

function byte_stream(data: FileData): ReadableStream<Uint8Array> {
  if (data instanceof ReadableStream) return data;
  if (data instanceof Blob) return data.stream();
  return new ReadableStream({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  });
}

async function collect(stream: ReadableStream<Uint8Array>) {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The collected result of a guest command. Nonzero exit status does not reject `run()`. */
export interface RunResult {
  readonly status: CommandStatus;
  readonly stdout: Uint8Array;
  readonly stderr: Uint8Array;
}

/** What a mount entry mounts: a disk, or a filesystem shared over virtio-fs. */
export type MountSource = DiskSource | FS<object, any>;

/**
 * One entry of the mount table that the default boot realizes, like a line
 * of fstab.
 *
 * @example A writable data disk and a scratch tmpfs
 * ```ts
 * const mounts: Mount[] = [
 *   rootImage(),
 *   { path: "/data", source: "data.ext4", type: "ext4" },
 *   { path: "/scratch", type: "tmpfs" },
 * ];
 * ```
 */
export interface Mount {
  /** The absolute, normalized guest path to mount at. `/` is the root. */
  readonly path: string;
  /**
   * What to mount: a disk source, attached as a block device, or a `FS`,
   * attached as a virtio-fs device. Absent for filesystems with no device,
   * such as `tmpfs`, which need a `type`.
   */
  readonly source?: MountSource;
  /**
   * The filesystem type. Without one, a disk is tried with each filesystem
   * the guest kernel supports on block devices, as BusyBox `mount` does, and
   * a shared filesystem is `virtiofs`.
   */
  readonly type?: string;
  /**
   * How the storage is opened and mounted. Defaults to `"rw"`.
   *
   * - `"rw"` opens the storage writable and mounts it read-write.
   * - `"ro"` opens it read-only and mounts it read-only.
   * - `"overlay"` opens it read-only and mounts it beneath a temporary
   *   writable layer in guest memory, so the guest can write to it but the
   *   storage never changes and the writes last only as long as the boot.
   *
   * A filesystem that needs to write to read-only storage fails to mount,
   * such as an ext4 image whose journal needs recovery.
   */
  readonly mode?: "rw" | "ro" | "overlay";
  /** Filesystem-specific mount options, passed to the kernel as mount data. */
  readonly options?: string;
}

/** Options for {@link GuestAgent.shutdown} and {@link GuestAgent.reboot}. */
export interface PowerOptions {
  /** Time to finish before the machine is killed, in milliseconds. Defaults to 30 000. */
  timeoutMs?: number;
}

/**
 * The Lowland guest-agent integration and the capabilities bound to its
 * private vsock connection. Pass this object to `bootMachine()` as a plugin,
 * then use its capabilities after `bootMachine()` resolves.
 */
export interface GuestAgent extends MachinePluginProvider {
  /**
   * Asks PID 1 to stop the guest, sync and unmount its filesystems and power off.
   * Resolves with the machine’s exit, including `"kill"` if the deadline expires.
   */
  shutdown(options?: PowerOptions): Promise<MachineExit>;
  /**
   * Asks PID 1 to reboot and waits for the new boot’s hooks to finish.
   * Joins a reboot already in progress, including one started by the guest.
   * Rejects if the request cannot be sent or the machine ends instead.
   */
  reboot(options?: PowerOptions): Promise<void>;
  /** Access files and directories in the current guest. */
  readonly fs: FileSystem;
  /**
   * Starts a program with streaming standard I/O, and resolves to the
   * running process.
   *
   * Takes an argv array rather than a command string: the array is the argv
   * the program receives, exactly as `execve` would see it, with no shell in
   * between to quote, split, or expand. An argument containing spaces is one
   * element. The first element is looked up on the guest's `PATH`. If the
   * program does not exist, the promise rejects with a `SystemError` whose
   * code is `"ENOENT"`.
   *
   * A guest currently runs up to eight processes at once. Further calls wait
   * for a slot rather than failing.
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
  readonly mount: MountCall;
  /** Unmount a filesystem at a path in the guest. */
  readonly unmount: Unmount;
  /**
   * The guest device node of the block device with this serial, such as
   * `/dev/vdb`. The mount table's disks have the serials `m0`, `m1`, and so
   * on, after their index in `mounts`. The serial must match exactly, spaces
   * included. Needs sysfs at `/sys`. Rejects with a `SystemError` whose code
   * is `"ENODEV"` if no disk has the serial, and with an `Error` if more than
   * one does.
   */
  disk(serial: string): Promise<string>;
}

/**
 * File, mount and process operations of {@link GuestAgent}, plus the step
 * that makes `/sysroot` the root. Power requests are available after boot.
 */
export interface GuestBoot extends Pick<
  GuestAgent,
  "fs" | "mount" | "unmount" | "disk" | "spawn" | "run"
> {
  /**
   * Makes `/sysroot` the root, as `switch_root` does. `/sysroot` must be a
   * mount point, and `/sysroot/dev`, `/sysroot/proc`, and `/sysroot/sys` must
   * have filesystems mounted on them, normally by moving `/dev`, `/proc`, and
   * `/sys` there. This deletes the initramfs's files, ends every process the
   * boot started, and has the agent enter the new root, then start `init` if
   * the agent was given one. Calls made after it resolves run in the new
   * root. The agent switches root once per boot.
   */
  switchRoot(): Promise<void>;
}

type GuestOperations = Omit<GuestBoot, "switchRoot">;

/** Options for {@link guestAgent}. */
export interface GuestAgentOptions {
  /**
   * The mount table for the default boot. Each entry with a source becomes a
   * device: a block device with the serial `m<i>`, or a virtio-fs device with
   * the tag `m<i>`, where `i` is its index here. The boot mounts the entry at
   * `/` first and then the others in order, beneath `/sysroot`, then makes
   * `/sysroot` the root. At most one entry can be at `/`. With one, a tmpfs
   * is mounted at `/run` (mode 0755) and at `/tmp` (mode 1777) right after
   * it, unless the table has an entry at that path. Without one, the agent
   * stays on its initramfs and mounts the others there. Each path is
   * resolved with the root as `/`, so symlinks in an image never lead out of
   * it, and missing directories are created. If a step fails, the boot
   * unmounts what it mounted, or remounts it read-only, before rejecting.
   */
  mounts?: readonly Mount[];
  /**
   * Replaces the default boot. The machine has booted the agent from its
   * initramfs, with devtmpfs on `/dev` and nothing else mounted. `boot` makes
   * whatever calls it needs and resolves when the guest is ready. The
   * devices of `mounts` are still attached.
   */
  boot?: (guest: GuestBoot) => Promise<void>;
  /**
   * A program for the agent to start in the new root, like the kernel starts
   * `/init`. Its exit powers the machine off, after the agent has stopped
   * every process and unmounted the filesystems. Needs a mount at `/` or a
   * `boot` that calls `switchRoot()`.
   */
  init?: readonly string[];
}

/**
 * A step of the guest's boot failed. `cause` is the step's error, usually a
 * `SystemError`, and `kernelLog` is the end of the kernel log at the time,
 * which often says why in the kernel's own words.
 */
export class GuestBootError extends Error {
  /** The step that failed, such as `mounting m0 (app.ext4) at /`. */
  readonly step: string;
  /** The last lines of the guest kernel's log, or empty if it was unreachable. */
  readonly kernelLog: string;

  constructor(step: string, options: { cause: unknown; detail?: string; kernelLog?: string }) {
    const reason = options.cause instanceof Error ? options.cause.message : String(options.cause);
    super(`${step}: ${reason}${options.detail ? ` (${options.detail})` : ""}`, {
      cause: options.cause,
    });
    this.name = "GuestBootError";
    this.step = step;
    this.kernelLog = options.kernelLog ?? "";
  }
}

const readiness = new WeakMap<GuestAgent, (machine: Machine) => Promise<void>>();
const machines_with_agent = new WeakSet<MachineSetup>();

/** @internal Dependency hook for guest integrations whose booted work requires the agent. */
export function wait_for_agent(agent: GuestAgent, machine: Machine): Promise<void> {
  const wait = readiness.get(agent);
  if (!wait) throw new TypeError("guest agent was not created by guestAgent()");
  return wait(machine);
}

const MODES = ["rw", "ro", "overlay"] as const;

const INIT_ENVIRONMENT = [
  "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
  "HOME=/",
  "TERM=linux",
];

function normalized_path(path: string) {
  return (
    path === "/" ||
    (path.startsWith("/") &&
      path
        .slice(1)
        .split("/")
        .every((part) => part !== "" && part !== "." && part !== ".."))
  );
}

function is_filesystem(source: MountSource): source is FS<object, any> {
  return (
    typeof source === "object" &&
    "root" in source &&
    typeof (source as Partial<FS<object, any>>).lookup === "function"
  );
}

function check_mounts(mounts: readonly Mount[]) {
  let root: Mount | undefined;
  for (const mount of mounts) {
    if (typeof mount.path !== "string" || !normalized_path(mount.path)) {
      throw new TypeError(`mount paths must be absolute and normalized: ${mount.path}`);
    }
    if (mount.path === "/") {
      if (root) throw new TypeError("only one mount can be at /");
      root = mount;
    }
    if (mount.mode !== undefined && !MODES.includes(mount.mode)) {
      throw new TypeError(`mount mode must be "rw", "ro", or "overlay", got ${mount.mode}`);
    }
    if (mount.source === undefined && !mount.type) {
      throw new TypeError(`the mount at ${mount.path} needs a source or a type`);
    }
  }
  return root;
}

/** How a step names a mount source: what the caller gave, where that is short. */
function describe_source(source: MountSource): string {
  if (typeof source === "string") return source;
  if (source instanceof URL) return source.protocol === "file:" ? source.pathname : source.href;
  if (source instanceof Uint8Array || source instanceof ArrayBuffer) {
    return `${source.byteLength} bytes`;
  }
  if (source instanceof Response) return source.url || "a response";
  if (source instanceof Blob) return "a blob";
  if (is_filesystem(source)) return "a shared filesystem";
  return "capacity" in source ? "block storage" : "a file handle";
}

/** A failure to find a filesystem type for a disk, with every type's error. */
class TypeProbeError extends Error {
  readonly attempts: readonly (readonly [string, SystemError])[];

  constructor(attempts: readonly (readonly [string, SystemError])[]) {
    // EINVAL means "not this filesystem", so any other error is the one that
    // explains the failure, such as EROFS from ext4 on read-only storage.
    const explaining = attempts.find(([, error]) => error.code !== "EINVAL") ?? attempts.at(-1);
    super(explaining ? explaining[1].message : "no filesystem type supports block devices", {
      cause: explaining?.[1],
    });
    this.attempts = attempts;
  }
}

/** Runs one boot step, turning its failure into a {@link GuestBootError}. */
async function step<T>(
  client: GuestClientCapabilities,
  name: string,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof GuestBootError) throw error;
    const kernelLog = await kernel_log_tail(client);
    if (error instanceof TypeProbeError) {
      const tried = error.attempts.map(([type, failure]) => `${type}: ${failure.code}`);
      throw new GuestBootError(name, {
        cause: error.cause ?? error,
        detail: tried.length ? `tried ${tried.join(", ")}` : undefined,
        kernelLog,
      });
    }
    throw new GuestBootError(name, { cause: error, kernelLog });
  }
}

/** The last lines of the kernel log, or nothing if the guest cannot say. */
async function kernel_log_tail(client: GuestClientCapabilities): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const log = await Promise.race([
      client.kernel_log(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), 1000);
      }),
    ]);
    // The first line may be cut off, and each record starts with its level.
    return log
      .split("\n")
      .slice(1)
      .filter(Boolean)
      .slice(-20)
      .map((line) => line.replace(/^<\d+>/, ""))
      .join("\n");
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

async function make_directory(guest: GuestOperations, path: string) {
  let prefix = "";
  for (const part of path.split("/").filter(Boolean)) {
    prefix += `/${part}`;
    try {
      await guest.fs.mkdir(prefix, { mode: 0o755 });
    } catch (error) {
      if (!(error instanceof SystemError && error.code === "EEXIST")) throw error;
    }
  }
}

/** Every block device that has a serial, by serial. */
/**
 * Every block device that has a serial, by serial. A serial is compared
 * exactly: virtio-blk's sysfs attribute is the ID up to its first NUL, with
 * no newline, and printable spaces are part of it.
 */
async function find_disks(guest: GuestOperations): Promise<Map<string, string[]>> {
  const disks = new Map<string, string[]>();
  for await (const entry of guest.fs.readDir("/sys/block")) {
    let serial: string;
    try {
      serial = await guest.fs.readTextFile(`/sys/block/${entry.name}/serial`);
    } catch (error) {
      // Only virtio block devices have a serial.
      if (error instanceof SystemError && error.code === "ENOENT") continue;
      throw error;
    }
    if (serial) disks.set(serial, [...(disks.get(serial) ?? []), `/dev/${entry.name}`]);
  }
  return disks;
}

/** The one device with `serial` among `disks`. */
function disk_with_serial(disks: Map<string, string[]>, serial: string): string {
  const devices = disks.get(serial) ?? [];
  if (devices.length > 1) {
    throw new Error(
      `more than one disk has the serial ${JSON.stringify(serial)}: ${devices.join(", ")}`,
    );
  }
  if (!devices[0]) throw new SystemError(E.NODEV);
  return devices[0];
}

/** The filesystems the guest kernel can mount from a block device, as BusyBox `mount` reads them. */
async function block_filesystems(guest: GuestOperations): Promise<string[]> {
  const table = await guest.fs.readTextFile("/proc/filesystems");
  return table
    .split("\n")
    .filter((line) => line && !line.startsWith("nodev"))
    .map((line) => line.trim());
}

/**
 * One mount the default boot made, in the order it made them: a mount at
 * `path`, or the mount it moved from `from` to `path`.
 */
interface MountRecord {
  readonly path: string;
  readonly from?: string;
}

/**
 * Mounts on the directory `path` names beneath `root`, resolved with `root`
 * as `/`, so a symlink in an image never sends a mount outside it. Records
 * where the mount went, as a path, for {@link unwind_mounts}; `from` marks a
 * move.
 */
async function mount_in(
  guest: GuestOperations,
  client: GuestClientCapabilities,
  mounted: MountRecord[],
  root: string,
  path: string,
  mount: (target: string) => Promise<void>,
  from?: string,
) {
  const directory = await client.open_directory_in(root, path);
  try {
    const target = `/proc/self/fd/${directory.fd}`;
    const where = await guest.fs.readLink(target);
    await mount(target);
    mounted.push(from === undefined ? { path: where } : { path: where, from });
  } finally {
    await directory.close();
  }
}

/**
 * Leaves storage the failed boot mounted clean: undoes its mounts in
 * reverse, unmounting each, or remounting it read-only if it stays busy, then
 * syncs. A writable ext4 left mounted would need journal recovery before it
 * could be mounted read-only. A move is undone by moving the mount back, so
 * the paths recorded before it name their mounts again: a moved /dev hides
 * whatever the table mounted beneath /sysroot/dev. /proc moved last, so it
 * comes back first. A move that cannot be undone is detached instead. Bounded, because it only tidies up after an error that is
 * reported anyway.
 */
async function unwind_mounts(guest: GuestOperations, mounted: readonly MountRecord[]) {
  const unwind = async () => {
    for (const { path, from } of mounted.toReversed()) {
      if (from !== undefined) {
        // switchRoot() may have deleted the initramfs's empty directory.
        await make_directory(guest, from).catch(() => {});
        try {
          await guest.mount(path, from, { flags: MountFlags.MOVE });
        } catch {
          // Still covering what the table mounted beneath it: detach it
          // lazily instead, so those mounts are reachable again.
          await guest.unmount(path, { flags: UnmountFlags.DETACH }).catch(() => {});
        }
        continue;
      }
      try {
        await guest.unmount(path);
      } catch {
        await guest
          .mount(null, path, { flags: MountFlags.REMOUNT | MountFlags.RDONLY })
          .catch(() => {});
      }
    }
    await guest.fs.sync().catch(() => {});
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    unwind().catch(() => {}),
    new Promise((resolve) => (timer = setTimeout(resolve, 5000))),
  ]);
  clearTimeout(timer);
}

/**
 * Scratch space in memory, whatever the root is, unless the table has its own
 * entry at the path.
 */
const SCRATCH_MOUNTS: readonly Mount[] = [
  { path: "/run", type: "tmpfs", options: "mode=0755" },
  { path: "/tmp", type: "tmpfs", options: "mode=1777" },
];

/** The default boot: realize the mount table, then switch root if it has one. */
async function boot_mount_table(
  guest: GuestBoot,
  client: GuestClientCapabilities,
  mounts: readonly Mount[],
  mounted: MountRecord[],
) {
  await step(client, "mounting /proc, /sys and /dev/pts", async () => {
    await make_directory(guest, "/proc");
    await guest.mount("proc", "/proc", { type: "proc" });
    await make_directory(guest, "/sys");
    await guest.mount("sysfs", "/sys", { type: "sysfs" });
    await make_directory(guest, "/dev/pts");
    await guest.mount("devpts", "/dev/pts", { type: "devpts" });
  });

  const has_disks = mounts.some(
    (mount) => mount.source !== undefined && !is_filesystem(mount.source),
  );
  const disks = has_disks
    ? await step(client, "finding the disks", () => find_disks(guest))
    : new Map<string, string[]>();
  let filesystems: Promise<string[]> | undefined;

  const root = mounts.find((mount) => mount.path === "/");
  const prefix = root ? "/sysroot" : "";
  const table = mounts.map((mount, index) => ({ mount, index }));
  if (root) {
    for (const mount of SCRATCH_MOUNTS) {
      if (!mounts.some(({ path }) => path === mount.path)) table.push({ mount, index: -1 });
    }
  }
  // The root goes first, so nothing it would cover is mounted before it, and
  // the scratch filesystems next, so they cover nothing of the table's.
  const rank = ({ mount, index }: (typeof table)[number]) =>
    mount.path === "/" ? 0 : index === -1 ? 1 : 2;
  table.sort((a, b) => rank(a) - rank(b));
  for (const { mount, index } of table) {
    const source = mount.source;
    const name = source === undefined ? mount.type! : `m${index} (${describe_source(source)})`;
    await step(client, `mounting ${name} at ${mount.path}`, async () => {
      let device: string;
      let type = mount.type;
      if (source === undefined) {
        device = mount.type!;
      } else if (is_filesystem(source)) {
        device = `m${index}`;
        type ??= "virtiofs";
      } else {
        device = disk_with_serial(disks, `m${index}`);
      }
      const mode = mount.mode ?? "rw";
      const options = mount.options;

      const attempt = async (at: string, flags: number) => {
        if (type) return guest.mount(device, at, { type, flags, data: options });
        filesystems ??= block_filesystems(guest);
        const attempts: [string, SystemError][] = [];
        for (const candidate of await filesystems) {
          try {
            await guest.mount(device, at, { type: candidate, flags, data: options });
            return;
          } catch (error) {
            if (!(error instanceof SystemError)) throw error;
            attempts.push([candidate, error]);
          }
        }
        throw new TypeProbeError(attempts);
      };

      // The root mounts on /sysroot itself. Everything else is a path in
      // the root, or in the initramfs without one.
      const place = (mount_at: (target: string) => Promise<void>) =>
        mount.path === "/"
          ? make_directory(guest, "/sysroot")
              .then(() => mount_at("/sysroot"))
              .then(() => void mounted.push({ path: "/sysroot" }))
          : mount_in(guest, client, mounted, prefix || "/", mount.path, mount_at);

      if (mode !== "overlay") {
        await place((target) => attempt(target, mode === "ro" ? MountFlags.RDONLY : 0));
        return;
      }
      // The layers live in the initramfs, beneath the root to be.
      const layers = `/run/lowland/m${index}`;
      await make_directory(guest, `${layers}/lower`);
      await attempt(`${layers}/lower`, MountFlags.RDONLY);
      mounted.push({ path: `${layers}/lower` });
      await make_directory(guest, `${layers}/rw`);
      await guest.mount("tmpfs", `${layers}/rw`, { type: "tmpfs", data: "mode=0755" });
      mounted.push({ path: `${layers}/rw` });
      await make_directory(guest, `${layers}/rw/upper`);
      await make_directory(guest, `${layers}/rw/work`);
      await place((target) =>
        guest.mount("overlay", target, {
          type: "overlay",
          data: `lowerdir=${layers}/lower,upperdir=${layers}/rw/upper,workdir=${layers}/rw/work`,
        }),
      );
    });
  }
  if (!root) return;

  await step(client, "moving /dev, /proc and /sys into /sysroot", async () => {
    // /proc goes last: the others name their targets through it.
    for (const name of ["dev", "sys", "proc"]) {
      await mount_in(
        guest,
        client,
        mounted,
        "/sysroot",
        name,
        (target) => guest.mount(`/${name}`, target, { flags: MountFlags.MOVE }),
        `/${name}`,
      );
    }
  });
  await guest.switchRoot();
}

/**
 * Deletes the initramfs's files, as `switch_root` does, but never crosses
 * into another filesystem: `/sysroot`, and anything mounted beneath the
 * initramfs, stay.
 */
async function delete_initramfs(guest: GuestOperations) {
  const initramfs = (await guest.fs.lstat("/")).dev;
  const remove = async (path: string): Promise<boolean> => {
    const info = await guest.fs.lstat(path);
    if (info.dev !== initramfs) return false;
    if (info.isDirectory) {
      const names: string[] = [];
      for await (const entry of guest.fs.readDir(path)) names.push(entry.name);
      let empty = true;
      for (const name of names) empty = (await remove(`${path}/${name}`)) && empty;
      if (!empty) return false;
    }
    await guest.fs.remove(path);
    return true;
  };
  const names: string[] = [];
  for await (const entry of guest.fs.readDir("/")) names.push(entry.name);
  for (const name of names) if (name !== "sysroot") await remove(`/${name}`);
}

/**
 * Creates a one-machine guest-agent integration. The plugin contributes the
 * agent as an initramfs, its vsock transport, and a device for each source
 * in `options.mounts`. Once the kernel has started the agent, the plugin
 * boots the guest: by default it realizes the mount table and makes its `/`
 * the root, or it runs `options.boot`. `bootMachine()` resolves once the
 * guest has booted. A failed step rejects with a {@link GuestBootError}.
 *
 * The agent is the guest's PID 1. On `guest.shutdown()` or a guest's
 * `poweroff`, it ends every process, syncs and unmounts the filesystems,
 * then powers off; `reboot` does the same, then reboots.
 *
 * @example Boot the canonical image beneath a writable overlay
 * ```ts
 * const guest = guestAgent({ mounts: [rootImage()] });
 * await using machine = await bootMachine({ cpus: 1, plugins: [guest] });
 * await guest.shutdown();
 * ```
 *
 * @example Boot a writable ext4 root with a host directory at /src
 * ```ts
 * const guest = guestAgent({
 *   mounts: [
 *     { path: "/", source: "root.ext4", type: "ext4" },
 *     { path: "/src", source: new NodeFS("./src") },
 *   ],
 * });
 * ```
 */
export function guestAgent(options: GuestAgentOptions = {}): GuestAgent {
  const mounts = [...(options.mounts ?? [])];
  const root = check_mounts(mounts);
  const init = options.init && [...options.init];
  if (init) {
    if (!init.length || init.some((arg) => typeof arg !== "string")) {
      throw new TypeError("init must be a nonempty array of strings");
    }
    if (!root && !options.boot) {
      throw new TypeError("init needs a mount at / or a boot that calls switchRoot()");
    }
  }
  const vsock = vsockDevice();
  const client = create_guest_client(vsock);
  let configured = false;
  let attached_machine: Machine | undefined;
  // This boot's readiness. A reboot gives the machine a new memory, and the
  // agent has to boot the guest again over a new session.
  let ready: { memory: WebAssembly.Memory; promise: Promise<void> } | undefined;
  let is_ready = false;

  const boot = async (machine: Machine) => {
    await wait_for_guest(client, machine);
    let switched = false;
    const guest: GuestBoot = {
      ...operations,
      async switchRoot() {
        if (switched) throw new Error("the guest has already switched root");
        const sysroot = await step(client, "switching root", () => agent.fs.stat("/sysroot"));
        await step(client, "deleting the initramfs", () => delete_initramfs(agent));
        await step(client, "switching root", () =>
          client.switch_root(init && { argv: init, env: INIT_ENVIRONMENT }),
        );
        switched = true;
        try {
          await wait_for_guest(client, machine);
        } catch (error) {
          // PID 1 cannot reply once the session is over, so when it cannot
          // enter the new root or start init, it says why on its console and
          // powers off.
          throw new GuestBootError("switching root", {
            cause: error,
            detail: "the agent reports why on the machine's console",
          });
        }
        const root = await agent.fs.stat("/");
        if (root.dev !== sysroot.dev || root.ino !== sysroot.ino) {
          throw new GuestBootError("switching root", {
            cause: new Error("the new session's root is not /sysroot"),
          });
        }
      },
    };
    // What the default boot mounted, so a failure can leave it clean.
    const mounted: MountRecord[] = [];
    try {
      if (options.boot) await options.boot(guest);
      else await boot_mount_table(guest, client, mounts, mounted);
    } catch (error) {
      // Once PID 1 has switched root, its shutdown owns the mounts.
      if (!switched) await unwind_mounts(agent, mounted);
      throw error;
    }
    if (init && !switched) {
      throw new GuestBootError("starting init", {
        cause: new Error("the boot did not call switchRoot()"),
      });
    }
  };

  const wait = (machine: Machine) => {
    if (!configured)
      return Promise.reject(new Error("guest agent is not attached to this machine"));
    if (attached_machine && attached_machine !== machine) {
      return Promise.reject(new Error("guest agent is attached to a different machine"));
    }
    attached_machine = machine;
    if (ready?.memory !== machine.memory) {
      is_ready = false;
      // The previous boot's session died with its kernel.
      client.reset();
      const current = {
        memory: machine.memory,
        promise: boot(machine).then(() => {
          if (ready === current) is_ready = true;
        }),
      };
      ready = current;
    }
    return ready.promise;
  };

  // PID 1 serves one session at a time. Use the existing connection so a
  // request never queues behind its own session.
  let rebooting: Promise<void> | undefined;
  let shutting_down = false;

  const power_machine = () => {
    if (!attached_machine) throw new Error("guest agent is not attached to a machine");
    return attached_machine;
  };

  const with_deadline = async <T>(machine: Machine, timeout: number, done: Promise<T>) => {
    // The deadline covers a stuck request, the next boot's hooks and devices
    // that are still flushing after the guest has powered off.
    const timer = setTimeout(machine.kill, timeout);
    try {
      return await done;
    } finally {
      clearTimeout(timer);
    }
  };

  const poweroff = async (machine: Machine) => {
    // If a requested reboot fails, shut down the current boot instead.
    if (rebooting) await rebooting.catch(() => {});
    await ready?.promise;
    // The guest can also reboot itself, including just as we send SIGUSR2.
    // Re-issue the request on each completed boot until the machine exits.
    for (;;) {
      const next = machine.nextBoot;
      if (!machine.rebooting) void client.signal_init(SIG.USR2);
      await next;
    }
  };

  const reboot = async (machine: Machine) => {
    const booted = machine.nextBoot;
    if (machine.rebooting) return booted;
    if (!is_ready) throw new Error("guest agent is not ready");
    const request = async () => {
      if (!(await client.signal_init(SIG.TERM)) && !machine.rebooting)
        throw new Error("could not ask PID 1 to reboot");
      await booted;
    };
    // Even a request stuck waiting for a reply ends with the machine.
    await Promise.race([request(), booted]);
  };

  const plugin: MachinePlugin = {
    async configure(setup) {
      if (configured) throw new Error("guest agent is already attached to a machine");
      if (machines_with_agent.has(setup)) {
        throw new Error("a machine supports one guest agent");
      }
      configured = true;
      machines_with_agent.add(setup);

      setup.devices.add(vsock);
      setup.initramfs.add(load_agent_initramfs());
      for (const [index, mount] of mounts.entries()) {
        const source = mount.source;
        if (source === undefined) continue;
        if (is_filesystem(source)) {
          setup.devices.add(fileSystemDevice(source, { tag: `m${index}` }));
          continue;
        }
        const storage = await diskStorage(source, { writable: (mount.mode ?? "rw") === "rw" });
        try {
          setup.devices.add(blockDevice(storage, { serial: `m${index}` }));
        } catch (error) {
          // The device never reached the machine, so nothing else will close
          // storage opened here.
          await storage.close?.();
          throw error;
        }
      }
    },
    async booted(machine) {
      await wait(machine);
    },
  };

  const operations: GuestOperations = {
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
        // run() owns the process: disposing of it closes its descriptors and
        // hangs up its terminal, which ends a write that a descendant never
        // reads. It signals the process only if it hasn't been reaped, which
        // is when run() fails. Not awaited, since that write may outlast it.
        void child[Symbol.asyncDispose]().catch(() => {});
      }
      if (input_error) throw input_error.error;
      return result;
    },
    async disk(serial) {
      return disk_with_serial(await find_disks(agent), serial);
    },
  };

  const agent: GuestAgent = {
    ...operations,
    async shutdown({ timeoutMs = 30_000 } = {}) {
      const machine = power_machine();
      if (!shutting_down) {
        shutting_down = true;
        // A lost connection can mean PID 1 is already shutting down. Give
        // it the full deadline to finish before cutting power.
        void poweroff(machine).catch(() => {});
      }
      return with_deadline(machine, timeoutMs, machine.exited);
    },
    async reboot({ timeoutMs = 30_000 } = {}) {
      const machine = power_machine();
      if (shutting_down) throw new Error("the guest is shutting down");
      rebooting ??= reboot(machine).finally(() => {
        rebooting = undefined;
      });
      return with_deadline(machine, timeoutMs, rebooting);
    },
    [machinePlugin]() {
      return plugin;
    },
  };
  readiness.set(agent, wait);
  return agent;
}
