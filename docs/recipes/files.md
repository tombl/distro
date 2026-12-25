# Files and disks

These continue from the `guest` in the [package's README](../../packages/lowland/README.md#usage).
Its root is read-only apart from `/tmp`.

## Copy files in and out

```js
await guest.fs.mkdir("/tmp/work");
await guest.fs.writeTextFile("/tmp/work/a.txt", "hello\n");
console.log(await guest.fs.readTextFile("/tmp/work/a.txt"));

for await (const entry of guest.fs.readDir("/tmp/work")) console.log(entry.name);
```

`writeFile()` also takes a stream, so a download can go straight to a file:

```js
const response = await fetch("/data.csv");
if (!response.ok) throw new Error(`data.csv: ${response.status}`);
await guest.fs.writeFile("/tmp/data.csv", response.body);
```

## Share a host directory

```js
import { fileSystemDevice } from "lowland/machine";
import { NodeFS } from "lowland/node";

const source = fileSystemDevice(new NodeFS("./src", { readOnly: true }), { tag: "source" });
// Boot with `source`, then:
await guest.fs.mkdir("/tmp/src");
await guest.mount("source", "/tmp/src", { type: "virtiofs" });
```

Without `readOnly`, the guest can change your files. In a browser, use
`new BrowserFS(directoryHandle)` from `lowland/browser` instead of `NodeFS`.

## Read a large disk over HTTP as needed

Any object with a `capacity` and a `read()` can be a disk. This one fetches only
what the guest reads. The server must support `Range` requests.

```js
import { blockDevice } from "lowland/machine";

async function httpStorage(url) {
  const head = await fetch(url, { method: "HEAD" });
  const capacity = Number(head.headers.get("content-length"));
  if (!head.ok || !capacity || capacity % 512) throw new Error(`cannot use ${url} as a disk`);
  return {
    capacity,
    async read(offset, target) {
      const end = Math.min(offset + target.byteLength, capacity) - 1;
      const response = await fetch(url, { headers: { range: `bytes=${offset}-${end}` } });
      if (response.status !== 206) throw new Error(`${url}: expected 206, got ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      target.set(bytes);
      return bytes.length;
    },
  };
}

const disk = blockDevice(await httpStorage("https://example.com/app.erofs"));
// Boot with `disk`, then:
await guest.fs.mkdir("/tmp/app");
await guest.mount("/dev/vdb", "/tmp/app", { type: "erofs", flags: MountFlags.RDONLY });
```

Disks are `/dev/vda`, `/dev/vdb` and so on, in the order you pass them to
`bootMachine()`. Every read of the guest's is a request, so add a cache if it
reads the same blocks again.
