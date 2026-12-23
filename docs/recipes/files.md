# Files and disks

These continue from the `guest` in [Get started](start.md). Devices go in the
`devices` array of `bootMachine()`, so add them before boot. New directories
outside `/tmp` need [a writable root](start.md#make-the-whole-root-writable).

[Recipes](README.md) · [`FileSystem`](../reference/guest.md#filesystem) · [`lowland/devices`](../reference/devices.md)

## Copy files in and out

```js
await guest.fs.mkdir("/tmp/work");
await guest.fs.writeTextFile("/tmp/work/a.txt", "hello\n");
console.log(await guest.fs.readTextFile("/tmp/work/a.txt"));

for await (const entry of guest.fs.readDir("/tmp/work")) console.log(entry.name);
```

A download can go straight to a file:

```js
const response = await fetch("/data.csv");
await guest.fs.writeFile("/tmp/work/data.csv", response.body);
```

For many small files, send one archive. `archive` is a `.tar.gz` as bytes or a
stream.

```js
await guest.run(["tar", "-xz", "-C", "/tmp/work"], { input: archive });
```

## Share a host directory

```js
import { fileSystemDevice } from "lowland/devices";
import { NodeFS } from "lowland/node";

const source = fileSystemDevice(new NodeFS("./src", { readOnly: true }), { tag: "source" });
// Boot with `source` in devices, then:
await guest.fs.mkdir("/tmp/src");
await guest.mount("source", "/tmp/src", { type: "virtiofs" });
```

Without `readOnly`, the guest can change your files. In a browser, use
`new BrowserFS(directoryHandle)` from `lowland/browser`.

## Keep data between runs in Node.js

Create a disk once, then attach it to each machine.

```sh
npx lowland image --format ext4 --size 64M -f ./README.md:/README.md -o data.ext4
```

```js
import { blockDevice } from "lowland/devices";
import { fileStorage } from "lowland/node";

const data = blockDevice(await fileStorage("data.ext4", { writable: true }), { serial: "data" });
// Boot with `data` in devices, then:
await guest.fs.mkdir("/tmp/data");
await guest.mount("/dev/disk/by-id/virtio-data", "/tmp/data", { type: "ext4" });
// ...
await guest.shutdown(); // writes everything to the disk
```

The guest finds each disk by its `serial`. Names such as `/dev/vda` change when
you add another disk.

## Keep data between visits in a browser

A disk in the origin private file system survives reloads. Only a worker can
open one, so the disk runs in a worker of its own.

`disk-worker.js`

```js
import { opfsStorage } from "lowland/browser";
import { blockDevice } from "lowland/devices";
import { serveDevice, serveDeviceError } from "lowland/machine";

try {
  const root = await navigator.storage.getDirectory();
  const file = await root.getFileHandle("data.img", { create: true });
  const access = await file.createSyncAccessHandle();
  if (access.getSize() === 0) access.truncate(256 * 1024 * 1024);
  serveDevice(self, blockDevice(opfsStorage(access, { writable: true }), { serial: "data" }));
} catch (error) {
  serveDeviceError(self, error);
}
```

In the page:

```js
import { workerDevice } from "lowland/machine";

const worker = new Worker(new URL("./disk-worker.js", import.meta.url), { type: "module" });
const data = await workerDevice(worker);
void data.virtio.closed.finally(() => worker.terminate());
// Boot with `data` in devices.
```

A new disk is blank. Format it from the guest before you mount it, with an
image that includes the `e2fsprogs` package:

```js
await guest.run(["mke2fs", "-t", "ext4", "/dev/disk/by-id/virtio-data"]);
```

`workerDevice()` rejects with `NoModificationAllowedError`, or
`InvalidStateError` in Safari, while another tab has the disk open. Create a new
worker for each boot.

## Boot a downloaded disk

```js
import { blobStorage, blockDevice } from "lowland/devices";

const response = await fetch("/app.erofs");
if (!response.ok) throw new Error(`app.erofs: ${response.status}`);
if (response.headers.get("content-type")?.startsWith("text/html")) {
  throw new Error("app.erofs is missing: the server sent a page");
}
const disk = blockDevice(blobStorage(await response.blob()), { serial: "system" });
```

## Read a large disk over HTTP as needed

Any object with a `capacity` and a `read()` can be a disk. This one fetches
only the ranges the guest reads. The server must support `Range` requests.

```js
import { blockDevice } from "lowland/devices";

async function httpStorage(url) {
  const head = await fetch(url, { method: "HEAD" });
  const capacity = Number(head.headers.get("content-length"));
  if (!head.ok || !capacity || capacity % 512) throw new Error(`cannot use ${url} as a disk`);
  return {
    capacity,
    async read(offset, target) {
      const end = Math.min(offset + target.byteLength, capacity) - 1;
      if (end < offset) return 0;
      const response = await fetch(url, { headers: { range: `bytes=${offset}-${end}` } });
      if (response.status !== 206) throw new Error(`${url}: expected 206, got ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length !== end - offset + 1) throw new Error(`${url}: short response`);
      target.set(bytes);
      return bytes.length;
    },
  };
}

const disk = blockDevice(await httpStorage("https://example.com/app.erofs"), { serial: "system" });
```

Every guest read is a request, so add a cache if the guest rereads the same
blocks. See [`BlockStorage`](../reference/devices.md#blockstorage).
