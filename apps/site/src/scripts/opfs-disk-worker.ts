// SPDX-License-Identifier: MIT

import { blockDevice, serveDevice, serveDeviceError, type BlockStorage } from "lowland/machine";

const installCapacity = 1024 ** 3;
const previousInstallCapacity = 256 * 1024 ** 2;

type Configuration = {
  handle: FileSystemFileHandle;
  capacity?: number;
  serial?: string;
  // Only the site installer may initialize a new disk. The smaller device
  // tests use the same worker without an installation or a boot directory.
  target?: FileSystemDirectoryHandle;
};

const configuration = await new Promise<Configuration>((resolve) =>
  addEventListener("message", (event: MessageEvent<Configuration>) => resolve(event.data), {
    once: true,
  }),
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

async function storage(access: FileSystemSyncAccessHandle): Promise<BlockStorage> {
  // Check both files under the exclusive disk handle. A second tab may
  // have completed an installation between page load and acquiring it.
  const size = access.getSize();
  let capacity = configuration.capacity ?? size;
  const boot = configuration.target;
  if (boot) {
    const entries = new Map<string, FileSystemHandleKind>();
    for await (const entry of boot.values()) entries.set(entry.name, entry.kind);
    const retry = entries.get(".installing") === "directory";
    // The marker can predate the first write. Keep an allocated disk from
    // the previous installer at its original size, but start empty ones fresh.
    capacity = retry && size === previousInstallCapacity ? size : installCapacity;
    if (
      (!retry && entries.size > 0) ||
      size > capacity ||
      (!(retry && size === capacity) && !isEmpty(access, size))
    ) {
      throw new DOMException("A local disk already exists.", "InvalidStateError");
    }
  } else if (configuration.serial === "root") {
    const magic = new Uint8Array(2);
    if (access.read(magic, { at: 1024 + 56 }) !== 2 || magic[0] !== 0x53 || magic[1] !== 0xef) {
      throw new Error("The local disk has no ext4 filesystem.");
    }
  } else if (size !== 0 && size !== capacity) {
    throw new Error("Disk capacity does not match its file.");
  }

  // The live system can probe a blank block device without allocating it.
  // Only the first write by the installer needs the backing file.
  let blank = size < capacity;
  return {
    capacity,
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
        access.truncate(capacity);
        // Chromium in incognito mode can return normally without growing
        // the file when over quota. Don't let later writes leave a partial disk.
        if (access.getSize() !== capacity) {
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
}

let access: FileSystemSyncAccessHandle | undefined;
try {
  access = await openAccessHandle(configuration.handle);
  serveDevice(self, blockDevice(await storage(access), { serial: configuration.serial }));
} catch (error) {
  access?.close();
  serveDeviceError(self, error);
}
