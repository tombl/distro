# `lowland`

`lowland` runs Linux machines from the command line in Node, or from
JavaScript in Node and browsers. It needs Node.js 24.20 or later on 24.x, or 26.7 or later.

```sh
npm install lowland
```

## Running commands

```sh
npx lowland run uname -a
npx lowland run -v ./src:/work -w /work sh -c 'ls -l'
npx lowland run --image app.erofs -v data.ext4:/data --network nat my-app
```

`lowland run` boots a fresh machine, runs one command, and exits with the
command's status. With no command, it starts a shell. Standard input, output,
and error are connected directly.

When stdin is a terminal, the shell runs on a guest terminal of the same size,
with job control: Ctrl-C and Ctrl-Z reach its foreground job, and resizing the
window resizes the guest terminal. `-t`, `--tty` runs a given command on a
terminal too, such as `npx lowland run -t vi`. Otherwise commands run over
pipes, with stdout and stderr kept separate.

- `-v`, `--volume <src:dst[:rw|:ro|:O]>` mounts a host directory, which is
  shared, or a disk image in any block filesystem the guest supports. `rw`,
  the default, writes through to the source, `ro` mounts it read-only, and
  `O` mounts it beneath a temporary overlay: the guest can write to it, but
  the source never changes. A volume at `/` replaces the root image.
- `--image <path>` boots another root image, such as one from `lowland image`,
  instead of the canonical image. It is `-v <path>:/:O`, so running an image
  never changes it.
- `-w`, `--workdir <dir>` sets the working directory, `/` by default.
- `-e`, `--env <name[=value]>` sets an environment variable, or passes one
  through from the host.
- `--cpus <count>` boots more virtual CPUs than the default of one.
- `--network nat` gives the guest egress through the host's sockets: its TCP
  connections, UDP datagrams and DNS lookups go out as lowland's own. The default,
  `--network none`, has no network.
- `-t`, `--tty` runs the command on a terminal. stdin must be a terminal.

## Exit status

`lowland` exits with one convention for every command:

| Status | Meaning |
| --- | --- |
| 0 | success |
| 125 | lowland itself failed, such as for an argument error, a failed build, or a machine that cannot run |
| 126 | `lowland run`: the command cannot be executed |
| 127 | `lowland run`: the command is not found |
| 128 + *n* | `lowland run`: signal *n* killed the command |
| anything else | `lowland run`: the command's own exit status |

## JavaScript

Run a program in Node or a browser with the bundled read-only root.

```js
import { blockDevice, bootMachine, guestAgent, MountFlags } from "lowland";
import { rootImage } from "lowland/image";

const agent = guestAgent();
const disk = blockDevice(await rootImage(), { serial: "system" });
await using machine = await bootMachine({ cpus: 1, devices: [agent, disk] });
const guest = await agent.init(machine);
await guest.fs.mkdir("/system");
await guest.mount("/dev/disk/by-id/virtio-system", "/system", { type: "erofs", flags: MountFlags.RDONLY });
await guest.enterRoot("/system");
await guest.mount("tmpfs", "/tmp", { type: "tmpfs", data: "mode=1777" });

const result = await guest.run(["uname", "-a"]);
console.log(new TextDecoder().decode(result.stdout));
```

The machine starts one kernel. `agent.init(machine)` waits for its guest
session and mounts proc, sysfs and devpts. Mount the disk, then enter it
before running programs. The agent runs as PID 1 from its own initramfs.

`guest.run(argv)` collects stdout, stderr and the exit status.
`guest.spawn(argv)` gives you streams, a status promise and an optional
terminal. Use `guest.fs` to work with guest files. Only `/tmp` is writable here.
For a writable view of the whole image see [Get started](https://github.com/tombl/distro/blob/main/docs/recipes/start.md#make-the-whole-root-writable).

Call `await guest.shutdown()` to flush persistent disks. `machine.close()`
pulls the plug instead: it stops the machine without shutting the guest down.
`await using` calls it as the scope ends. `machine.exited` reports poweroff,
reboot, kill or crash. To reboot, construct fresh devices and start another
machine.

## Entry points

Import the parts you need.

| Import | Contents |
| --- | --- |
| `lowland` | The machine, device and guest APIs together |
| `lowland/machine` | `bootMachine()`, and `virtioDevice()` for writing your own devices |
| `lowland/devices` | Disks, consoles, networks, shared filesystems, vsock and entropy |
| `lowland/guest` | `guestAgent()`, processes, files, and mounts inside a machine |
| `lowland/image` | `rootImage()`, the bundled system image as read-only storage |
| `lowland/image/build` | `buildImage()`, which builds images in Node |
| `lowland/build` | `build()`, file and tree operations, commands and content-addressed stores |
| `lowland/pkgs` | Package recipes and `lib` helpers for defining your own |
| `lowland/erofs` | `readImage()`, `packTree()`, `mountImage()`, and `mergeImages()`: EROFS images read, written, and merged in JavaScript |
| `lowland/network` | Ethernet, IPv4, IPv6, DHCP, DNS, TCP, UDP and Fetch adapters |
| `lowland/node` | `NodeFS`, `fileStorage()`, `natNetwork()`, socket proxies and `diskStore()` |
| `lowland/browser` | `BrowserFS`, the origin private file system for the guest |

For a custom image, use `fileStorage(path)` from `lowland/node` or
`blobStorage(blob)` from `lowland/devices`. Pass the storage to `blockDevice`.
Only import `lowland/image` when you want the bundled root filesystem.
For a custom initramfs without the guest agent, use `lowland/machine` with `lowland/devices`.

These files load relative to their modules, so they need no configuration in
Node or browsers. Bundlers that emit `new URL(..., import.meta.url)` assets,
such as Vite 8, need no configuration either. The Vite 7 development server
moves prebundled dependencies into `node_modules/.vite/deps` without these
files, so exclude the package from dependency optimization there:

```js
// vite.config.js
export default {
  optimizeDeps: { exclude: ["lowland"] },
};
```

## Building images

```sh
npx lowland image --package busybox --package curl \
  --file ./build/app:/usr/local/bin/app:0755 \
  --output app.erofs
```

For a standalone guest executable, you can omit the packages entirely.
These commands work offline once you have installed `lowland`.

```sh
npx lowland image -f ./hello:/bin/hello -o hello.erofs
npx lowland run --image hello.erofs hello
```

`lowland image` accepts the same options as `buildImage()` from
`lowland/image/build`. Supply at least one package, file or link.

- `-p`, `--package <name|path>` installs a package by name, or from a local
  `.apk` file. Repeat it for each package.
- `-f`, `--file <host:guest[:mode]>` copies a host file or directory into the
  image, with an optional octal mode.
- `-l`, `--link <guest=target>` creates a symbolic link.
- `--format` is `erofs` (the default) or `ext4`.
- `--compression` is `deflate` (the default), `lzma`, or `none`, and applies
  to EROFS only.
- `--label` sets the filesystem label. There is none by default.
- `--size` sets the image size, such as `64M`. It defaults to `256M`.
- `-o`, `--output <file>` is the image file to write.

Run `npx lowland image --help` for a summary.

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

The recipes in `lowland/pkgs`, such as `sqlite3()`, compile packages from source
in Lowland machines. They are trees too, so `union` can combine them with your
files. See [Package recipes](https://github.com/tombl/distro/blob/main/docs/recipes/packages.md)
to write your own.

## Documentation

See [the manual](https://github.com/tombl/distro/blob/main/docs/README.md) for recipes, limits and the
[API reference](https://github.com/tombl/distro/blob/main/docs/reference/README.md).

## License

The TypeScript and JavaScript sources are under the MIT license in `LICENSE`.
The patches in `dist/pkgs` are under the licenses of the programs they change.
The package also contains these programs, whose licenses are in `licenses/`:

- `vmlinux.wasm`, the Linux kernel, under `GPL-2.0-only WITH Linux-syscall-note`.
- `agent.cpio`, the guest agent under the MIT license, linked with musl.
- `rootfs.erofs`, with BusyBox under `GPL-2.0-only`, apk-tools under
  `GPL-2.0-only` linked with OpenSSL under `Apache-2.0`, and Mozilla's CA
  certificates under `MPL-2.0`. The programs are linked with musl.
- `builder.erofs`, with the same programs, mke2fs from e2fsprogs under
  `GPL-2.0-only` with parts under the LGPL, and erofs-utils under
  `GPL-2.0-or-later`.

The source of each version is the tag with its number, such as
[`v0.1.0`](https://github.com/tombl/distro/tree/v0.1.0). It has the recipe for
each of these programs, with the address and checksum of the program's own
source and the patches applied to it.
