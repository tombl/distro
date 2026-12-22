# lowland

Lowland runs the Linux kernel, ported to WebAssembly, inside a browser tab or a Node.js process.
You can embed it in your own app as a sandbox for Linux programs.

Try it at [low.land](https://low.land). Read the documentation at
[the manual](docs/README.md).

## Run a command

Install `lowland` with `npm install lowland`. Save this as `hello.mjs` and run `node hello.mjs`.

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

const result = await guest.run(["uname", "-a"]);
console.log(new TextDecoder().decode(result.stdout));
```

This example mounts the bundled image read-only. To use a local EROFS file,
replace `await rootImage()` with `await fileStorage("app.erofs")` from
`lowland/node`. See the [quick start](docs/library/README.md)
for browser setup and the [porting guide](docs/library/your-own-software.md) for the SDK.

The [porting template](templates/port) builds a C program into an image. Run
`npm run boot` in the template to try it in Node and `npm run dev` to open it
in a browser. Both hosts use the same [module](templates/port/hello.mjs).
To distribute the program by itself, run `nix build .#apk` in the template.

## Package

[`lowland`](packages/lowland) is the one npm package. Its entry points are layers you can
use on their own:

| Entry point           | Description                                                  |
| --------------------- | ------------------------------------------------------------ |
| `lowland`             | The machine, device and guest APIs together.                 |
| `lowland/machine`     | Boots a Linux machine and attaches devices to it.            |
| `lowland/devices`     | Disks, consoles, networks, shared filesystems and vsock.     |
| `lowland/guest`       | Runs programs and works with files inside a booted machine.  |
| `lowland/image`       | The canonical system image, and `lowland/image/build`.       |
| `lowland/node`        | Host files, directories and socket adapters. |
| `lowland/browser`     | `BrowserFS`, the origin private file system for the guest.   |

It also provides the `lowland` command line, [networking](docs/recipes/networking.md)
and [package builds](docs/js-build.md).

## Building from source

See [contributing.md](contributing.md).
