# Serve a disk to the guest

A block device reads and writes `BlockStorage`. Pick the adapter for where
the bytes live. Each one is read-only unless you pass `{ writable: true }`,
and each one rejects a disk that is not whole 512-byte sectors.

| Bytes                    | Adapter                    | Import            | Writable | Closing the storage                     |
| ------------------------ | -------------------------- | ----------------- | -------- | --------------------------------------- |
| A `Uint8Array`           | `memoryStorage(bytes)`     | `lowland/devices` | yes      | writes stay in `bytes`    |
| A `Blob` or `File`       | `blobStorage(blob)`        | `lowland/devices` | no       | does nothing                            |
| A file path or `file:` URL | `await fileStorage(path)` | `lowland/node`    | yes      | closes the file it opened               |
| A Node `FileHandle`      | `await fileStorage(handle)` | `lowland/node`   | yes      | leaves the handle open for you to close |
| An OPFS sync access handle | `opfsStorage(access)`    | `lowland/browser` | yes      | flushes and closes the handle           |

```js
import { blockDevice, memoryStorage } from "lowland/devices"
import { bootMachine } from "lowland/machine"

await using machine = await bootMachine({
  cpus: 1,
  initramfs: [initramfs],
  devices: [blockDevice(memoryStorage(diskBytes, { writable: true }), { serial: "data" })],
})
```

The machine closes each device's storage when it exits.

## Read a file on demand in Node

`fileStorage` reads only the blocks the guest touches, so the size of the
file does not matter. A guest flush calls `datasync()`.

```js
import { blockDevice } from "lowland/devices"
import { fileStorage } from "lowland/node"

const disk = blockDevice(await fileStorage("data.ext4", { writable: true }), { serial: "data" })
```

Pass a path and the storage owns the file: it opens it, closes it with the
device, and closes it at once if the file is not a disk. Pass a `FileHandle`
and you keep ownership: it stays open after the machine exits, so you can
reuse it, and it must already be open for writing (`"r+"`) if the storage is
writable.

## Serve a disk over HTTP

A disk on a web server can be served two ways.

**Download it once as a blob.** The browser keeps the body, often on disk
rather than in memory, and `blobStorage` reads ranges of it as the guest asks.
Check the response yourself: a dev server answers a missing file with its
HTML page and status 200.

```js
import { blobStorage } from "lowland/devices"

const response = await fetch("/disks/app.img")
if (!response.ok) throw new Error(`failed to load app.img: ${response.status}`)
if (response.headers.get("content-type")?.startsWith("text/html")) {
  throw new Error("app.img is missing: the server sent a page")
}
const storage = blobStorage(await response.blob())
```

The whole disk downloads before the machine boots. To share it between
machines, keep the blob and give each machine its own `blobStorage`.

**Fetch ranges as the guest reads them.** Implement `BlockStorage` with HTTP
range requests when the disk is large and the guest reads little of it.
Use an immutable URL and byte-for-byte serving without content encoding.
The server must answer `Range` with 206 and expose `Content-Range` to the client.

```js
async function httpStorage(url) {
  const head = await fetch(url, { method: "HEAD" })
  if (!head.ok) throw new Error(`failed to load ${url}: ${head.status}`)
  const size = head.headers.get("content-length")
  const capacity = Number(size)
  if (!size || !Number.isSafeInteger(capacity) || capacity < 0 || capacity % 512) {
    throw new Error("expected a known length in whole sectors")
  }

  return {
    capacity,
    async read(offset, target) {
      const end = Math.min(offset + target.byteLength, capacity) - 1
      if (end < offset) return 0
      const response = await fetch(url, { headers: { range: `bytes=${offset}-${end}` } })
      if (response.status !== 206) throw new Error(`${url}: expected 206, got ${response.status}`)
      const bytes = new Uint8Array(await response.arrayBuffer())
      const range = `bytes ${offset}-${end}/${capacity}`
      if (response.headers.get("content-range") !== range || bytes.length !== end - offset + 1) {
        throw new Error("unexpected disk range")
      }
      target.set(bytes)
      return bytes.byteLength
    },
  }
}
```

Every guest read becomes a request, so put a cache in `read()` if the guest
rereads the same blocks, and fetch whole aligned chunks (64 KiB, say) rather
than exactly the requested range. Use `target` only until `read()` settles:
it is the guest's memory.

## Keep a browser disk across reloads

Writable disks in a browser belong in the origin private file system. See
[Store a disk in OPFS](opfs.md).

## Storage permissions and mount permissions

Two separate switches decide whether the guest changes a disk:

- **The storage** decides whether the device accepts writes. Without
  `writable: true` it has no `write()`, so the device tells Linux it is
  read-only and no guest can write it, whatever it mounts.
- **The mount** decides what the guest asks for. A read-write mount of
  read-only storage fails, and so does a read-only mount of a filesystem that
  must write to mount, such as an ext4 image whose journal needs recovery.
  An overlay mount takes read-only storage and keeps the guest's writes in
  guest memory until the boot ends.

Open storage writable only when the guest should change the bytes behind it.
To let the guest write without changing the disk, use read-only storage and
[a writable overlay](overlay.md).
