// SPDX-License-Identifier: MIT

import {
  bootMachine,
  entropyDevice,
  type Machine,
  type MachineExit,
  type Network,
  type NetworkAttachment,
} from "./machine/index.ts";
import type { MachinePlugin } from "./machine/plugin.ts";
import { close_failed_boot_devices } from "./machine/plugin-internal.ts";
import { rootImage } from "./image/index.ts";
import {
  guestAgent,
  type ChildProcess,
  type FileSystem,
  type GuestAgent,
  type Mount,
  type MountSource,
  type PowerOptions,
  type RunOptions,
  type RunResult,
  type SpawnOptions,
} from "./guest/index.ts";

// A storage adapter can have a path of its own. A mount describes either a
// source or a device-less filesystem, such as tmpfs.
function is_mount(image: LinuxOptions["image"]): image is Mount {
  return (
    typeof image === "object" &&
    image !== null &&
    "path" in image &&
    ("source" in image ||
      ("type" in image && !(image instanceof Blob) && !(image instanceof Response)))
  );
}

/** The configuration of a machine created by `bootLinux()`. */
export interface LinuxOptions {
  /**
   * The root filesystem. Defaults to the bundled image from `rootImage()`
   * in `lowland/image`, with BusyBox, apk and CA certificates.
   *
   * The default and any source you supply get a private, temporary writable
   * layer. To control how the root is mounted, pass a mount entry at `/`.
   */
  image?: Mount | MountSource;
  /** Further mount table entries, such as disks, shares and tmpfs. */
  mounts?: readonly Mount[];
  /**
   * A network from `createNetwork()` in `lowland/machine` to attach the
   * machine to. The caller owns the network and closes it.
   */
  network?: Network;
  /** Virtual CPUs to boot. Defaults to 1. */
  cpus?: number;
  /** A program to start in the root once it has booted; its exit powers the machine off. */
  init?: readonly string[];
  /**
   * Further plugins, configured after the machine's own devices. Supplied
   * devices are closed even if validation or boot fails.
   */
  plugins?: readonly MachinePlugin[];
}

/** A booted guest and the machine and network attachment it uses. */
export interface Linux extends AsyncDisposable {
  readonly machine: Machine;
  readonly guest: GuestAgent;
  /** The caller owns the network. This attachment belongs to the machine. */
  readonly network: NetworkAttachment | undefined;
  readonly fs: FileSystem;
  readonly exited: Promise<MachineExit>;
  /** Start a command with streaming standard I/O. */
  spawn(argv: readonly string[], options?: SpawnOptions): Promise<ChildProcess>;
  /** Collect the command’s status and output. */
  run(argv: readonly string[], options?: RunOptions): Promise<RunResult>;
  /** Ask PID 1 to power off, killing the machine if the deadline expires. */
  shutdown(options?: PowerOptions): Promise<MachineExit>;
  /** Wait for a new boot, including all plugin hooks. */
  reboot(options?: PowerOptions): Promise<void>;
  /** Stop immediately. Buffered writes can be lost. */
  kill(): void;
}

/**
 * Boot the bundled Linux system or a custom image. This combines
 * `bootMachine()` from `lowland/machine` with `guestAgent()` from `lowland/guest`.
 *
 * Each value owns one live machine. Shut it down with `await using` or
 * `shutdown()`: the guest ends its processes, then syncs and unmounts its
 * filesystems, so writes to disks reach their files.
 *
 * @example Run a command
 * ```ts
 * import { bootLinux } from "lowland";
 *
 * await using linux = await bootLinux();
 * const result = await linux.run(["uname", "-a"]);
 * console.log(new TextDecoder().decode(result.stdout));
 * ```
 */
export async function bootLinux(options: LinuxOptions = {}): Promise<Linux> {
  const plugins = options.plugins ?? [];
  let guest: GuestAgent;
  let network: NetworkAttachment | undefined;
  try {
    const { image } = options;
    const root = is_mount(image) ? image : rootImage(image);
    if (root.path !== "/") throw new TypeError(`the image must be mounted at /, not ${root.path}`);
    guest = guestAgent({ mounts: [root, ...(options.mounts ?? [])], init: options.init });
    network = options.network?.attach();
  } catch (error) {
    await close_failed_boot_devices(plugins);
    throw error;
  }
  const machine = await bootMachine({
    cpus: options.cpus ?? 1,
    plugins: [guest, entropyDevice(), ...(network ? [network] : []), ...plugins],
  });
  return {
    machine,
    guest,
    network,
    fs: guest.fs,
    exited: machine.exited,
    run: guest.run,
    spawn: guest.spawn,
    shutdown: guest.shutdown,
    reboot: guest.reboot,
    kill: machine.kill,
    async [Symbol.asyncDispose]() {
      await guest.shutdown();
    },
  };
}
