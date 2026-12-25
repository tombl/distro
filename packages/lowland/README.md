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

## Programs that compute

A signal that a program does not handle ends it, even in a loop that makes no
system calls. A signal handler, `SIGSTOP` and Ctrl-Z wait for the program's next
system call.

More such loops than CPUs take turns about ten times a second. A loop runs on
while others have its CPU, so a guest can use more of the host's cores than it
has CPUs.

Safari cannot stop a loop in Wasm. The program is gone from the guest, but its
worker keeps one of the host's cores and its memory until the page closes, even
after the machine has closed. Chromium stops the worker after about two seconds,
Firefox and Node at once.

## License

The TypeScript and JavaScript sources are available under the MIT license. The
published package also contains `vmlinux.wasm`, which remains
`GPL-2.0-only WITH Linux-syscall-note`. The agent image also contains GPL-2.0-only BusyBox and MIT-licensed musl.
