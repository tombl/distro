// SPDX-License-Identifier: MIT

import type { BlockStorage } from "lowland/devices";

const MiB = 1024 ** 2;
// A fresh system uses 7 MiB on ext4, or 23 MiB with curl, jq and sqlite3.
const installCapacity = 128 * MiB;
const minimumCapacity = 64 * MiB;
// The installed page and kernel live in /boot, outside the ext4 file (~7 MiB).
const bootAllowance = 16 * MiB;
// A blank disk looks this big to Linux until the installer has chosen a size,
// because a disk can't change its capacity while the machine runs.
const blankCapacity = 1024 ** 4;

type Configuration = {
  // Workers have no import map, so the page resolves these for this one.
  modules: { devices: string; machine: string };
  handle: FileSystemFileHandle;
  /** Whether the file holds the installed system. */
  installed?: boolean;
  /** For tests: the size of a new, plain disk. */
  capacity?: number;
  // Only the site installer may initialize a new disk. The smaller device
  // tests use the same worker without an installation or a boot directory.
  target?: FileSystemDirectoryHandle;
};

const configuration = await new Promise<Configuration>((resolve) =>
  addEventListener("message", (event: MessageEvent<Configuration>) => resolve(event.data), {
    once: true,
  }),
);

// Firefox can stall before delivering the initial OPFS handles when the
// worker statically imports the machine. Receive them before loading it.
const { blockDevice }: typeof import("lowland/devices") = await import(
  configuration.modules.devices
);
const { serveDevice, serveDeviceError }: typeof import("lowland/machine") = await import(
  configuration.modules.machine
);

async function openAccessHandle(handle: FileSystemFileHandle): Promise<FileSystemSyncAccessHandle> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await handle.createSyncAccessHandle();
    } catch (error) {
      if (
        !(error instanceof DOMException) ||
        (error.name !== "NoModificationAllowedError" && error.name !== "InvalidStateError")
      ) {
        throw error;
      }
      // WebKit reports InvalidStateError for a held handle. Normalize only
      // here, so an occupied installation target still has a distinct error.
      if (attempt === 7) {
        throw new DOMException("The local disk is in use.", "NoModificationAllowedError");
      }
      await new Promise((resolve) => setTimeout(resolve, 10 * 2 ** attempt));
    }
  }
}

// A live session may have reserved space without installing. Never infer
// that a disk is empty just because it lacks a valid ext4 signature.
function isEmpty(access: FileSystemSyncAccessHandle, size: number) {
  if (size === 0) return true;
  const bytes = new Uint8Array(1024 * 1024);
  for (let at = 0; at < size;) {
    const count = access.read(bytes.subarray(0, size - at), { at });
    if (!count || bytes.subarray(0, count).some((byte) => byte !== 0)) return false;
    at += count;
  }
  return true;
}

async function diskDevice(access: FileSystemSyncAccessHandle) {
  // Check both files under the exclusive disk handle. A second tab may
  // have completed an installation between page load and acquiring it.
  const size = access.getSize();
  // How big the file is, or will be once Linux writes to it.
  let allocation = configuration.capacity ?? size;
  let blank = size === 0;
  const boot = configuration.target;
  if (boot) {
    const entries = new Map<string, FileSystemHandleKind>();
    for await (const entry of boot.values()) entries.set(entry.name, entry.kind);
    const retry = entries.get(".installing") === "directory";
    // Interrupted installs keep their chosen capacity, including disks from
    // older installers. The marker may also predate the first allocation.
    blank = !retry || size === 0;
    allocation = blank ? installCapacity : size;
    if (
      allocation < minimumCapacity ||
      allocation % MiB !== 0 ||
      (!retry && (entries.size > 0 || !isEmpty(access, size)))
    ) {
      throw new DOMException("A local disk already exists.", "InvalidStateError");
    }
  } else if (configuration.installed) {
    const magic = new Uint8Array(2);
    if (access.read(magic, { at: 1024 + 56 }) !== 2 || magic[0] !== 0x53 || magic[1] !== 0xef) {
      throw new Error("The local disk has no ext4 filesystem.");
    }
  } else if (size !== 0 && size !== allocation) {
    throw new Error("Disk capacity does not match its file.");
  }

  // The live system can probe a blank block device without allocating it.
  // Only the first write by the installer needs the backing file.
  const backend: BlockStorage = {
    capacity: boot && blank ? blankCapacity : allocation,
    read(offset, target) {
      if (blank) {
        target.fill(0);
        return target.byteLength;
      }
      let read = 0;
      while (read < target.byteLength) {
        const n = access.read(target.subarray(read), { at: offset + read });
        if (n === 0) break;
        read += n;
      }
      return read;
    },
    write(offset, data) {
      if (blank) {
        access.truncate(allocation);
        // Chromium in incognito mode can return normally without growing
        // the file when over quota. Don't let later writes leave a partial disk.
        if (access.getSize() !== allocation) {
          throw new DOMException(
            "Could not allocate the local disk. Check available browser storage.",
            "QuotaExceededError",
          );
        }
        blank = false;
      }
      let written = 0;
      while (written < data.byteLength) {
        const n = access.write(data.subarray(written), { at: offset + written });
        if (n === 0) break;
        written += n;
      }
      return written;
    },
    flush() {
      access.flush();
    },
    close() {
      try {
        access.flush();
      } finally {
        access.close();
      }
    },
  };

  async function prepare(requested: string) {
    let requestedCapacity = allocation;
    if (requested !== "default") {
      const match = /^(\d+)([MG])$/i.exec(requested);
      requestedCapacity = match
        ? Number(match[1]) * (match[2]!.toUpperCase() === "G" ? 1024 : 1) * MiB
        : 0;
      if (!Number.isSafeInteger(requestedCapacity) || requestedCapacity < minimumCapacity) {
        return "use a size of at least 64 MiB, e.g. --size 256M or --size 2G";
      }
    }

    if (!blank && requestedCapacity !== allocation) return "cannot resize an allocated disk";
    const failure = blank && (await refusal(requestedCapacity));
    if (failure) return failure;
    allocation = requestedCapacity;
    return String(requestedCapacity / MiB);
  }

  // Say why a blank disk can't have this size, without leaving it allocated.
  async function refusal(requestedCapacity: number) {
    // Estimates are advisory. Firefox and WebKit report the enforced quota,
    // and a failed over-quota allocation in WebKit shrinks its quota for the
    // rest of the session, so reject what is clearly too large up front.
    // Chromium reports usage + 10 GiB however little it will really allow.
    const estimate = await navigator.storage.estimate?.().catch(() => undefined);
    if (estimate?.quota !== undefined) {
      const available = Math.max(0, estimate.quota - (estimate.usage ?? 0));
      if (requestedCapacity - size + bootAllowance > available) {
        return `requested ${requestedCapacity / MiB} MiB disk exceeds browser storage quota (${Math.floor(available / MiB)} MiB available, ${bootAllowance / MiB} MiB needed for /boot)`;
      }
    }
    // The allocation itself is the real check. Try it with room for /boot,
    // then give the space back so the disk stays blank until the first
    // write. Chromium incognito reports an over-quota truncate as success
    // and leaves the size unchanged, so compare sizes as well.
    const current = access.getSize();
    const trial = requestedCapacity + bootAllowance;
    let failure: string | undefined;
    try {
      access.truncate(trial);
      if (access.getSize() !== trial) failure = "not enough browser storage";
    } catch (error) {
      failure = error instanceof Error ? error.message || error.name : String(error);
    } finally {
      access.truncate(current);
    }
    if (failure) {
      return `cannot allocate a ${requestedCapacity / MiB} MiB disk with ${bootAllowance / MiB} MiB for /boot: ${failure}`;
    }
  }

  // The usual size if it fits, or the smallest one. Zero if neither does.
  async function room() {
    if (!blank) return allocation / MiB;
    for (const size of [installCapacity, minimumCapacity])
      if (!(await refusal(size))) return size / MiB;
    return 0;
  }

  if (boot) {
    addEventListener("message", async (event: MessageEvent) => {
      if (event.data.type === "room") {
        const mib = await room().catch(() => 0);
        event.ports[0]!.postMessage(String(mib));
      }
      if (event.data.type !== "prepare") return;
      // Always answer: the installer waits for this reply.
      const reply = await prepare(event.data.size).catch(
        (error: unknown) =>
          `cannot prepare the disk: ${error instanceof Error ? error.message : error}`,
      );
      event.ports[0]!.postMessage(reply);
    });
  }
  return blockDevice(backend);
}

let access: FileSystemSyncAccessHandle | undefined;
try {
  access = await openAccessHandle(configuration.handle);
  serveDevice(self, await diskDevice(access));
} catch (error) {
  access?.close();
  serveDeviceError(self, error);
}
