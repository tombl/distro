// SPDX-License-Identifier: MIT

import {
  bootMachine,
  entropyDevice,
  type Machine,
  type MachineExit,
  type Network,
  type NetworkAttachment,
} from "./machine/index.ts";
import type { MachinePluginInput } from "./machine/plugin.ts";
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

/** The configuration of a machine created by `Linux.create()`. */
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
  plugins?: readonly MachinePluginInput[];
}

/**
 * A machine with the canonical kernel and the guest agent, booted into an
 * image: `bootMachine()` and `guestAgent()` from `lowland/machine` and
 * `lowland/guest`, composed.
 *
 * Each value owns one live machine. Shut it down with `await using` or
 * `shutdown()`: the guest ends its processes, then syncs and unmounts its
 * filesystems, so writes to disks reach their files.
 *
 * @example Run a command
 * ```ts
 * import { Linux } from "lowland";
 *
 * await using linux = await Linux.create();
 * const result = await linux.run(["uname", "-a"]);
 * console.log(new TextDecoder().decode(result.stdout));
 * ```
 */
export class Linux implements AsyncDisposable {
  /** The machine, for its lifecycle and its devices. */
  readonly machine: Machine;
  /** The guest agent, for mounts, disks and the rest of its API. */
  readonly guest: GuestAgent;
  /** The machine's attachment to `options.network`, or `undefined` without one. */
  readonly network: NetworkAttachment | undefined;

  private constructor(machine: Machine, guest: GuestAgent, network: NetworkAttachment | undefined) {
    this.machine = machine;
    this.guest = guest;
    this.network = network;
  }

  /** Boots a machine and its mount table. */
  static async create(options: LinuxOptions = {}): Promise<Linux> {
    const plugins = options.plugins ?? [];
    let guest: GuestAgent;
    let network: NetworkAttachment | undefined;
    try {
      const { image } = options;
      const root = is_mount(image) ? image : rootImage(image);
      if (root.path !== "/")
        throw new TypeError(`the image must be mounted at /, not ${root.path}`);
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
    return new Linux(machine, guest, network);
  }

  /** File operations in the guest. */
  get fs(): FileSystem {
    return this.guest.fs;
  }

  /** Settles once the machine has ended, and never rejects. */
  get exited(): Promise<MachineExit> {
    return this.machine.exited;
  }

  /** `guest.spawn()`: starts a command with streaming standard I/O, or on a terminal. */
  spawn(argv: readonly string[], options?: SpawnOptions): Promise<ChildProcess> {
    return this.guest.spawn(argv, options);
  }

  /** `guest.run()`: runs a command and collects its status, stdout and stderr. */
  run(argv: readonly string[], options?: RunOptions): Promise<RunResult> {
    return this.guest.run(argv, options);
  }

  /** `guest.shutdown()`: powers off, and kills after `timeoutMs` (30 000 ms). */
  shutdown(options?: PowerOptions): Promise<MachineExit> {
    return this.guest.shutdown(options);
  }

  /** `guest.reboot()`: resolves once the guest has booted again. */
  reboot(options?: PowerOptions): Promise<void> {
    return this.guest.reboot(options);
  }

  /** `machine.kill()`: stops at once. Writes the guest has not flushed are lost. */
  kill(): void {
    this.machine.kill();
  }

  /** `shutdown()`, with its default timeout. */
  async [Symbol.asyncDispose](): Promise<void> {
    await this.shutdown();
  }
}
