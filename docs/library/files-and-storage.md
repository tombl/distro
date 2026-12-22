# Files and storage

[Library](README.md) · [Manual](../README.md)

Attach storage to the machine before boot. Once the agent is ready, use
`guest.mount(source, path, options)` to put each filesystem where programs
expect it. The [quick start](README.md) shows how to mount the bundled
disk read-only.

## The root filesystem

For a writable view of the bundled disk, use a temporary overlay in place
of the quick start's mount and root switch. This is also how the CLI makes
a fresh root for each run.

```js
await guest.fs.mkdir("/lower");
await guest.mount("/dev/disk/by-id/virtio-system", "/lower", { type: "erofs", flags: MountFlags.RDONLY });
await guest.fs.mkdir("/rw");
await guest.mount("tmpfs", "/rw", { type: "tmpfs" });
await guest.fs.mkdir("/rw/upper");
await guest.fs.mkdir("/rw/work");
await guest.fs.mkdir("/system");
await guest.mount("overlay", "/system", {
  type: "overlay",
  data: "lowerdir=/lower,upperdir=/rw/upper,workdir=/rw/work",
});
await guest.enterRoot("/system");
```

Linux reads unchanged files from EROFS. New and changed files go into the
tmpfs upper directory and disappear on exit. Use this setup for the examples
below, which create directories under `/`. Mount a separate tmpfs at `/tmp`
if you want to hide temporary files baked into the image.

## Moving files in and out

`guest.fs` reads and writes files in the guest from JavaScript. Its methods look like those of
`node:fs/promises`, and they are carried out as system calls by the guest agent. They therefore
see exactly what programs in the guest see, with no cache in between, and they act as root.

The example service now accepts a set of files with the snippet, and returns the files the
snippet produced:

```js
await guest.fs.mkdir("/work");
for (const [name, contents] of Object.entries(files)) {
  await guest.fs.writeTextFile(`/work/${name}`, contents);
}

const process = await guest.spawn(["sh", "-c", code], { cwd: "/work" });
// ...wait for it as before...

const outputs = {};
for await (const entry of guest.fs.readDir("/work")) {
  if (entry.isFile) outputs[entry.name] = await guest.fs.readTextFile(`/work/${entry.name}`);
}
```

Failures reject with a `SystemError` whose `code` is the errno name, such as `"ENOENT"` or
`"EISDIR"`.

`writeFile()` also accepts a `ReadableStream`, so a download can go straight into the guest
without being held in memory on the host:

```js
const response = await fetch("https://example.com/data.tar.gz");
await guest.fs.writeFile("/work/data.tar.gz", response.body);
```

Each call is at least one round trip to the guest. For a large tree of small files, send one
archive and unpack it inside the guest instead:

```js
await guest.run(["tar", "-xz", "-C", "/work"], { input: archive }); // the .tar.gz as bytes or a stream
```

The same works in reverse with `tar -c` and the result's `stdout`.

## Sharing a host directory

Attach a host directory with a tag, then mount the tag inside the guest.
For a Node project, add this device to the machine's `devices` array.

```js
import { fileSystemDevice } from "lowland/devices";
import { NodeFS } from "lowland/node";

const source = fileSystemDevice(new NodeFS("./src", { readOnly: true }), {
  tag: "source",
  cache: false,
});
```

After entering the writable root, mount the directory.

```js
await guest.fs.mkdir("/src");
await guest.mount("source", "/src", { type: "virtiofs", flags: MountFlags.RDONLY });
```

In a browser, pass a directory handle to `new BrowserFS(handle)` from
`lowland/browser`. A writable share lets guest programs change the host's
files. Share only directories those programs should access.

## Keeping data between runs

### In Node.js

Add `blockDevice(await fileStorage("data.ext4", { writable: true }), { serial: "data" })`
to the machine. Import `fileStorage` from `lowland/node`. Use one writer
per disk. The machine closes the file on teardown.

### In a browser

An origin private file system (OPFS) disk needs a sync access handle.
Open an existing, formatted disk in a dedicated worker.

`disk-worker.js`

```js
import { blockDevice } from "lowland/devices";
import { serveDevice, serveDeviceError } from "lowland/machine";
import { opfsStorage } from "lowland/browser";

try {
  const root = await navigator.storage.getDirectory();
  const file = await root.getFileHandle("data.ext4");
  const handle = await file.createSyncAccessHandle();
  serveDevice(self, blockDevice(opfsStorage(handle, { writable: true }), { serial: "data" }));
} catch (error) {
  serveDeviceError(self, error);
}
```

On the page, add the returned device to the machine. Keep the worker
alive until its transport has closed.

```js
import { workerDevice } from "lowland/machine";

const worker = new Worker(new URL("./disk-worker.js", import.meta.url), { type: "module" });
const disk = await workerDevice(worker);
void disk.virtio.closed.finally(() => worker.terminate());
```

### Format and mount it

Use a disk containing a filesystem. A blank disk needs formatting first.
Check its identity before formatting, since formatting erases the contents.
`agent.init()` links each disk that has a `serial` at
`/dev/disk/by-id/virtio-<serial>`. Mount the existing filesystem by that name
after entering the root.

```js
await guest.fs.mkdir("/data", { recursive: true });
await guest.mount("/dev/disk/by-id/virtio-data", "/data", { type: "ext4" });
```

Give each disk its own `serial`. Kernel names such as `/dev/vda` follow the
order of the `devices` array, so they change when you add a disk before
another one.

### Don't lose writes

The guest kernel caches recent writes. Call `await guest.fs.sync()` after
writes that matter. Use `await guest.shutdown()` before disposing the
machine so PID 1 can sync and unmount filesystems. A tab closing or machine
disposal can interrupt pending writes.

The installed system at low.land sets the dirty page expiry and writeback intervals to
half a second and mounts ext4 with `commit=1`. This shortens the usual delay without making
every write synchronous. A reload can still lose recent changes. The library leaves the
kernel defaults alone.

Browser storage eviction is a separate risk. Use `navigator.storage.persist()` to request
persistent storage for your origin.

An ext4 disk that was not unmounted cleanly needs its journal recovered. Allow writes to the backing storage when you mount it for recovery.

### One tab at a time

Only one sync access handle can be open on an OPFS file. While one tab has the disk open,
`createSyncAccessHandle()` in another throws a `NoModificationAllowedError`, which reaches the
page as a rejection with that `name`. Tell the user the page is open elsewhere, or give each
tab its own file.

[Next · Networking](networking.md)
