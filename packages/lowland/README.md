# `lowland`

`lowland` runs Linux machines from JavaScript, in Node and in browsers: a
kernel compiled to WebAssembly, virtio devices, and a guest agent for
processes, files and mounts.

```sh
npm install lowland
```

## Usage

Boot a machine from an EROFS image and run a command in it:

```js
import { blockDevice, memoryStorage } from "lowland/devices";
import { guestAgent, MountFlags } from "lowland/guest";
import { bootMachine } from "lowland/machine";

const image = new Uint8Array(await (await fetch("/rootfs.erofs")).arrayBuffer());
const agent = guestAgent();
const disk = blockDevice(memoryStorage(image), { serial: "system" });

await using machine = await bootMachine({ cpus: 1, devices: [agent, disk] });
const guest = await agent.init(machine);
await guest.fs.mkdir("/system");
await guest.mount("/dev/disk/by-id/virtio-system", "/system", {
  type: "erofs",
  flags: MountFlags.RDONLY,
});
await guest.enterRoot("/system");

const result = await guest.run(["uname", "-a"]);
console.log(new TextDecoder().decode(result.stdout));
```

`bootMachine()` starts one kernel and takes ownership of its devices.
`agent.init(machine)` waits for the guest agent, which runs as PID 1 from its
own initramfs, and mounts proc, sysfs and devpts. You mount the disks, then
enter the one that holds your programs. The image needs `/dev`, `/proc` and
`/sys` directories.

`guest.run(argv)` collects a command's output and exit status.
`guest.spawn(argv)` returns the running process with its streams, and can give
it a terminal. Neither uses a shell.

`guest.shutdown()` flushes and unmounts filesystems, then powers off.
`machine.close()` pulls the plug instead, and `await using` calls it as the
scope ends. `machine.exited` reports why the machine ended. A reboot also ends
it: boot again with new devices.

In a browser, the page must be cross-origin isolated.

## Entry points

| Import | Contents |
| --- | --- |
| `lowland/machine` | `bootMachine()`, and `virtioDevice()` for writing your own devices |
| `lowland/devices` | Disks, consoles, network cards, shared filesystems, vsock and entropy |
| `lowland/guest` | `guestAgent()`, and processes, files and mounts inside a machine |
| `lowland/network` | An Ethernet switch, an IPv4 host with TCP and UDP, DHCP, DNS and Fetch adapters |
| `lowland/node` | `NodeFS`, which shares a host directory |
| `lowland/browser` | `BrowserFS` and `opfsStorage()`, for the browser's file system |

## Networking

A network is an Ethernet switch. Attach machines to it with
`networkDevice()`, and the host with `ipv4Host()`:

```js
import { networkDevice } from "lowland/devices";
import { dhcpServer, ethernetNetwork, httpToFetch, ipv4Host } from "lowland/network";

const network = ethernetNetwork();
const host = ipv4Host(network, "192.0.2.1/24");
dhcpServer(host, { gateway: host.address, dns: [host.address] });
host.forwardTcp(httpToFetch((request) => fetch(request)));

const nic = networkDevice(network, { dhcp: true });
```

Pass `nic` in `devices`. The kernel configures it over DHCP before the agent
starts. `forwardTcp()` receives the connections guests open to other
addresses, and here answers their HTTP requests with `fetch`.

## Shared directories

```js
import { fileSystemDevice } from "lowland/devices";
import { NodeFS } from "lowland/node";

const shared = fileSystemDevice(new NodeFS("/srv/share"), { tag: "host", cache: false });
// Pass `shared` in `devices`, then, once the agent is ready:
await guest.fs.mkdir("/tmp/host", { recursive: true });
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

## License

The TypeScript and JavaScript sources are available under the MIT license. The
published package also contains `vmlinux.wasm`, which remains
`GPL-2.0-only WITH Linux-syscall-note`.
