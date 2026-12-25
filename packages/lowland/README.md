# `lowland`

`lowland/machine` runs a Linux kernel compiled to WebAssembly and exposes
low-level machine and virtio device APIs.

`lowland/guest` is the Lowland guest-agent integration. It contributes its
private boot filesystem and vsock transport to a `lowland/machine` machine and
exposes processes, files and mounts through the returned agent.

`lowland/network` connects guests to each other, to the host and to `fetch()`.

## Installation

```sh
npm install lowland
```

## Usage

```js
import { blockDevice, bootMachine } from "lowland/machine";
import { guestAgent } from "lowland/guest";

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

const guest = guestAgent();
await using machine = await bootMachine({
  cpus: 1,
  plugins: [root, guest],
});

const result = await guest.run(["uname", "-a"]);
console.log(new TextDecoder().decode(result.stdout));
```

`exec()` returns a live `ChildProcess` with streaming standard I/O. `run()`
collects its status, stdout, and stderr and is convenient for bounded commands.
Both methods accept an argv array without shell parsing.

The plugin boots its private EROFS using the GPT partition label
`LOWLAND_AGENT`, so its position among block-device plugins is irrelevant. The
agent then requires exactly one attached EROFS or ext4 filesystem labeled
`LOWLAND_ROOT`, pivots into it, and unmounts its private boot filesystem.
Missing and duplicate system roots fail `bootMachine()` through the plugin
readiness hook.

An EROFS system image is always mounted read-only beneath a temporary writable
OverlayFS, so the system root is writable for the lifetime of the boot. An ext4
system disk is mounted read-write directly.

## Networking

Networking is another plugin:

```js
import { createNetwork } from "lowland/network";

const guest = guestAgent();
const network = createNetwork({ connectTcp, resolveDns });
const attachment = network.attach(guest);

await using machine = await bootMachine({
  cpus: 1,
  plugins: [root, guest, attachment],
});

console.log(attachment.address);
```

The attachment contributes the virtio NIC and configures it after the agent is
ready. Each agent supports one network attachment; attach multiple agents to
the same network to put them on one private IPv4 subnet.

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
const guest = guestAgent();
await using machine = await bootMachine({
  cpus: 1,
  plugins: [root, guest, shared],
});
await guest.fs.mkdir("/tmp/host");
await guest.mount("host", "/tmp/host", { type: "virtiofs" });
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
published package also contains `vmlinux.wasm`, which remains
`GPL-2.0-only WITH Linux-syscall-note`. The agent image also contains GPL-2.0-only BusyBox and MIT-licensed musl.
