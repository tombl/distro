# `lowland`

`lowland/machine` runs a Linux kernel compiled to WebAssembly and exposes
low-level machine and virtio device APIs.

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
import { blockDevice, bootMachine } from "lowland/machine";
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
  plugins: [root, agent],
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

## Your own devices

`virtioDevice()` makes a device for any virtio driver that the kernel has. Pass
it to `bootMachine()` with the plugins. A device belongs to one machine only,
and `device.virtio.closed` settles once it has released what it uses. This one
is a source of randomness:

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

## Networking

Networking is another plugin:

```js
import { createNetwork } from "lowland/network";

const agent = guestAgent();
const network = createNetwork({ connectTcp, resolveDns });
const attachment = network.attach(agent);

await using machine = await bootMachine({
  cpus: 1,
  plugins: [root, agent, attachment],
});

console.log(attachment.address);
```

The attachment contributes the virtio NIC and the kernel argument that configures
it. Each agent supports one network attachment; attach multiple agents to
the same network to put them on one private IPv4 subnet.

## Keyboard, mouse and touch

`inputDevices()` makes a keyboard, a pointer and a touchscreen, which the guest
sees as `/dev/input/event*`. In a browser, `forwardInput()` sends them what
happens on an element:

```js
import { inputDevices } from "lowland/machine";
import { forwardInput } from "lowland/browser/input";

const input = inputDevices();
forwardInput(element, input);
await using machine = await bootMachine({
  cpus: 1,
  plugins: [root, agent, input.keyboard, input.pointer, input.touch],
});
```

The element gets the keyboard when it is clicked. The pointer has an absolute
position, like a drawing tablet, so the guest's pointer follows the browser's.
Other hosts can send evdev events themselves, with `input.keyboard.send()`.

## Display

`gpuDevice()` adds a display, which the guest sees as `/dev/dri/card0` and
`/dev/fb0`. The guest draws, and `sink` shows the picture. In a browser,
`canvasSink()` shows it on a canvas:

```js
import { gpuDevice } from "lowland/machine";
import { canvasSink } from "lowland/browser/display";

const display = gpuDevice({ width: 1280, height: 720, sink: canvasSink(canvas) });
await using machine = await bootMachine({
  cpus: 1,
  plugins: [root, agent, display],
});
```

The screen stays off until a program sets a mode or turns it on, for example
with `echo 0 >/sys/class/graphics/fb0/blank`. `display.resize()` changes the
size that the display prefers; the guest decides when to follow. 3D needs a
`renderer`, which runs the guest's 3D commands. This package doesn't include one.

The display drivers are in a second kernel, `vmlinux-display.wasm`, which only
machines with a display load.

## Host directory adapters

`lowland/node` provides `NodeFS`, and
`lowland/browser` provides `BrowserFS`. Adapt them with the kernel's
`fileSystemDevice()` and mount the resulting virtio-fs device through the
agent:

```js
import { fileSystemDevice } from "lowland/machine";
import { NodeFS } from "lowland/node";

const shared = fileSystemDevice(new NodeFS("/srv/guest-share"), {
  tag: "host",
  cache: false,
});
const agent = guestAgent();
await using machine = await bootMachine({
  cpus: 1,
  plugins: [root, agent, shared],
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
failed rename can leave a partial destination or both names. Use `cache: false`
for directories modified outside the guest; this disables metadata and name
caching, but not the guest's data page cache.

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
code you trust. Use `--store DIR` to keep a store across weekly cache
rotation or share it with `diskStore(DIR)`.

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

`diskStore()` keeps results in `~/.cache/lowland/build` by default.
`memoryStore()` from `lowland/build` keeps them in memory. Pass
`await result.disk()` to `blockDevice` to attach a tree to a machine as a
read-only EROFS disk, without writing an image file.

## License

The TypeScript and JavaScript sources are available under the MIT license. The
published package also contains two builds of Linux, `vmlinux.wasm` and
`vmlinux-display.wasm`, which remain `GPL-2.0-only WITH Linux-syscall-note`. The guest agent is MIT-licensed and linked with MIT-licensed musl.
