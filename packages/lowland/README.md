# `lowland`

`lowland/machine` runs a Linux kernel compiled to WebAssembly, and lets you
write virtio devices for it. `lowland/devices` has the ones Lowland ships:
disks, consoles, shared directories, network interfaces, vsock and entropy.

`lowland/guest` is the Lowland guest-agent integration. It adds an initramfs
that holds the agent, and a vsock device to reach it, to a `lowland/machine`
machine. The host then runs processes and works with files and mounts through
it.

`lowland/network` connects guests to each other, to the host and to `fetch()`.

## Installation

```sh
npm install lowland
```

## Usage

```js
import { blockDevice } from "lowland/devices";
import { bootMachine } from "lowland/machine";
import { guestAgent, MountFlags } from "lowland/guest";

const rootfs = new Uint8Array(
  await fetch("/rootfs.erofs").then((response) => response.arrayBuffer()),
);
const root = blockDevice({
  capacity: rootfs.byteLength,
  read(offset, target) {
    const source = rootfs.subarray(offset, offset + target.byteLength);
    target.set(source);
    return source.byteLength;
  },
});

const agent = guestAgent();
await using machine = await bootMachine({
  cpus: 1,
  devices: [root, agent],
});

const guest = await agent.init(machine);
await guest.fs.mkdir("/system");
await guest.mount("/dev/vda", "/system", { type: "erofs", flags: MountFlags.RDONLY });
await guest.mount("tmpfs", "/system/tmp", { type: "tmpfs" });
await guest.enterRoot("/system");

const result = await guest.run(["uname", "-a"]);
console.log(new TextDecoder().decode(result.stdout));
```

`exec()` returns a live `ChildProcess` with streaming standard I/O. `run()`
collects its status, stdout, and stderr and is convenient for bounded commands.
Both methods accept an argv array without shell parsing.

The kernel runs the agent as PID 1 from the initramfs. `init()` waits for it and
mounts `/proc`, `/sys`, `/dev/pts` and `/dev/shm`. It takes an `AbortSignal` to stop waiting,
and rejects if the machine ends first.

The agent mounts nothing else and looks for no disk. Mount whatever the guest
should run on, then call `enterRoot()`, which needs `/dev`, `/proc` and `/sys`
directories there. For a writable system on an immutable image, mount an overlay
with the image as its lower layer:

```js
for (const path of ["/lower", "/overlay", "/system"]) await guest.fs.mkdir(path);
await guest.mount("/dev/vda", "/lower", { type: "erofs", flags: MountFlags.RDONLY });
await guest.mount("tmpfs", "/overlay", { type: "tmpfs" });
await guest.fs.mkdir("/overlay/upper");
await guest.fs.mkdir("/overlay/work");
await guest.mount("overlay", "/system", {
  type: "overlay",
  data: "lowerdir=/lower,upperdir=/overlay/upper,workdir=/overlay/work",
});
await guest.enterRoot("/system");
```

`shutdown()` and `reboot()` stop every process, unmount the filesystems and end
the machine, so a disk keeps everything that was written to it.

## How a machine ends

`machine.exited` says how a machine ended: `poweroff`, `reboot`, `kill`, or
`crash` with an `error`. It never rejects. A poweroff or reboot waits for the
devices to close. `machine.close()` pulls the plug and, like a crash, does not
wait for them. Before using a disk's storage again after either, wait for the
disk itself:

```js
await machine.close();
await root.virtio.closed;
```

## Devices

A `Device` is a plain record of what it brings to one machine: `virtio`
hardware, kernel `args` and `initramfs` archives, each optional. `bootMachine()`
combines them in order, then adds its own `args` and `initramfs`, so the
caller's win. The machine owns its devices from that call on, even if it fails
to boot, and a device belongs to one machine only.

`virtioDevice()` makes a device of your own, for any virtio driver that the
kernel has. This one is a source of randomness:

```js
import { virtioDevice } from "lowland/machine";

const entropy = virtioDevice(() => ({
  id: 4,
  queues: 1,
  kick(_index, queue) {
    for (const chain of queue) {
      let written = 0;
      for (const { array } of chain) {
        // `array` is the guest's own memory, which Web Crypto refuses.
        array.set(crypto.getRandomValues(new Uint8Array(array.length)));
        written += array.length;
      }
      chain.release(written);
    }
  },
}));
```

## Your own kernel

To change the kernel's kconfig, build it yourself and pass the URL of its
`vmlinux.wasm` as `kernel`:

```js
const machine = await bootMachine({
  cpus: 1,
  kernel: new URL("./vmlinux.wasm", import.meta.url),
  devices: [root, agent],
});
```

Build it from the exact commit of [tombl/linux](https://github.com/tombl/linux)
that your version of `lowland` uses. The interface between the two is private
and changes without notice. That commit is the `rev` in
`distro/by-name/linux/package.nix` of
[tombl/distro](https://github.com/tombl/distro), at the tag of your version, such
as `v1.2.3`.

`bootMachine()` rejects a kernel whose imports and exports don't match the
library, and its error names each difference. It can't notice a function that kept
its signature and changed its meaning.

## Networking

A network attachment is another device:

```js
import { createNetwork } from "lowland/network";

const agent = guestAgent();
const network = createNetwork({ connectTcp, resolveDns });
const attachment = network.attach(agent);

await using machine = await bootMachine({
  cpus: 1,
  devices: [root, agent, attachment],
});

console.log(attachment.address);
```

The attachment carries the virtio NIC and the kernel argument that configures
it. Each agent supports one network attachment; attach multiple agents to
the same network to put them on one private IPv4 subnet.

## Host directory adapters

`lowland/node` provides `NodeFS`, and
`lowland/browser` provides `BrowserFS`. Adapt them with
`fileSystemDevice()` and mount the resulting virtio-fs device through the
agent:

```js
import { fileSystemDevice } from "lowland/devices";
import { NodeFS } from "lowland/node";

const shared = fileSystemDevice(new NodeFS("/srv/guest-share"), {
  tag: "host",
  cache: false,
});
const agent = guestAgent();
await using machine = await bootMachine({
  cpus: 1,
  devices: [root, agent, shared],
});
const guest = await agent.init(machine);
await guest.fs.mkdir("/host");
await guest.mount("host", "/host", { type: "virtiofs" });
```

Pass `{ readOnly: true }` to `NodeFS` when read-only access is part of the trust
boundary. A read-only guest mount alone does not prevent writes through raw
filesystem requests. The Node adapter confines paths beneath its configured
root and does not follow final symlinks, but portable Node lacks the
descriptor-relative operations needed to make that confinement race-free
against an unrelated host process restructuring the directory. Use an OS
sandbox or native helper when that stronger boundary is required.

`BrowserFS` accepts OPFS and user-selected `FileSystemDirectoryHandle` values.
The browser API has no Unix inode metadata or atomic portable rename, so the
adapter synthesizes metadata and implements rename as copy-then-remove. A
replaced file keeps its old contents until the new ones are complete, but a
failed rename can leave both names, and closing the page during one can leave a
partial copy beside the source. On a disk that ignores case, a rename that only
changes case fails with `EEXIST`. Use `cache: false` for directories modified
outside the guest; this disables metadata and name caching, but not the guest's
data page cache.

## Building from recipes

Save this as `./system.mts` in a project that depends on `lowland`.

```ts
import { file, tree } from "lowland/build";

export const message = file("Hello from Lowland\n");
export default tree({ "/etc/motd": message });
```

```sh
npx lowland build ./system.mts
npx lowland build ./system.mts -o root
npx lowland build ./system.mts message -o -
```

The first command builds and caches the tree. The second creates
`root/etc/motd`. The third prints the named file's bytes. The CLI resolves
modules from the current directory and runs them on the host. Import only
code you trust.

Results are kept in `~/.cache/lowland/build`, which is a cache. The command
deletes what no build has used for 30 days, and builds it again if you need it.
It never deletes anything from a store that you name with `--store DIR`.
Finished packages come from https://cache.low.land if our CI has built the same
one. `--no-cache` leaves that out.

### Using the JavaScript API

`lowland/build` describes files and trees in JavaScript, and builds them into a
content-addressed store. Creating a description does no I/O. `build()` does the
work, and reuses what the store already has.

```js
import { build, file, host, tree, union } from "lowland/build";
import { diskStore } from "lowland/node";

const app = tree({ "/usr/bin/app": host(new URL("./app", import.meta.url)) });
const config = tree({ "/etc/motd": file("Hello from Lowland\n") });

const result = await build(union(app, config), { store: diskStore() });
const motd = await result.read("/etc/motd");
console.log(await motd.text());
```

`diskStore()` keeps results in `~/.cache/lowland/build` by default, the cache
that `lowland build` uses and cleans. Copy what you want to keep out of it, or
name a directory of your own, which is never cleaned: `diskStore("./store")`.
`memoryStore()` from `lowland/build` keeps them in memory. Pass
`await result.disk()` to `blockDevice` to attach a tree to a machine as a
read-only EROFS disk, without writing an image file.

## License

The TypeScript and JavaScript sources are available under the MIT license. The
published package also contains `vmlinux.wasm`, which remains
`GPL-2.0-only WITH Linux-syscall-note`. The guest agent is MIT-licensed and linked with MIT-licensed musl.
