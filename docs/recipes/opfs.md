# Store a disk in OPFS

The origin private file system keeps a writable disk in the browser across
reloads. Only a dedicated worker can open an OPFS file for synchronous reads
and writes, so the block device runs in a worker and the machine talks to it.

## The worker

Save this as `disk-worker.js`.

```js
import { blockDevice } from "lowland/devices"
import { serveDevice, serveDeviceError } from "lowland/machine"
import { opfsStorage } from "lowland/browser"

const DISK = "data.img"
const SIZE = 256 * 1024 * 1024

try {
  const root = await navigator.storage.getDirectory()
  const file = await root.getFileHandle(DISK, { create: true })
  // Throws NoModificationAllowedError (InvalidStateError in WebKit) while
  // another tab or worker holds the file.
  const access = await file.createSyncAccessHandle()
  // Give a new file its size and format it from the guest.
  if (access.getSize() === 0) access.truncate(SIZE)
  serveDevice(self, blockDevice(opfsStorage(access, { writable: true }), { serial: "data" }))
} catch (error) {
  serveDeviceError(self, error)
}
```

## The page

```js
import { bootMachine, workerDevice } from "lowland/machine"

const worker = new Worker(new URL("./disk-worker.js", import.meta.url), { type: "module" })
try {
  const disk = await workerDevice(worker)
  await using machine = await bootMachine({
    cpus: 1,
    initramfs: [initramfs],
    devices: [disk],
  })
  await machine.exited
  await disk.virtio.closed
} finally {
  worker.terminate()
}
```

The example assumes your initramfs knows how to mount the disk. Create a
new worker for each boot. The served device closes with its machine.

## Errors

`workerDevice` rejects with the error name and message sent through
`serveDeviceError`. To report a busy file, handle `NoModificationAllowedError`
and WebKit's `InvalidStateError` in the page.

An error a worker leaves uncaught also rejects `workerDevice`, but without
its name or message, so catch setup errors in the worker.

`opfsStorage` throws if the file is not whole 512-byte sectors, such as a
file left half-written by an earlier version of your app.

## Ownership

`opfsStorage` takes ownership of the access handle. When the machine exits
and the device closes, the storage flushes a writable disk and closes the
handle, which releases the file for the next boot or another tab. If
`opfsStorage` throws, it has already closed the handle. Do not use or close
the handle yourself after passing it in.

The page owns the worker. Keep it alive until `disk.virtio.closed` settles,
so the flush and close finish, then terminate it.

A guest `sync` flushes the handle. Writes the guest has not synced may be
lost if the tab closes, as with a real disk losing power.

A read-only disk (`opfsStorage(access)`) never writes, but the handle still
locks the file while it is open.
