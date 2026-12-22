# The library

Everything in this tab is built on `lowland`, an npm package that boots Linux
from JavaScript, in Node.js or a web page. You can embed the same machine in
your own app.

[Home](../README.md) · [Guides](#guides) · [Recipes](recipes.md) · [API reference](../reference/README.md)

## Install

Node.js 24.20 or later 24.x, or 26.7 or later:

```sh
npm install lowland
```

## From the command line

```sh
npx lowland run uname -a
```

`lowland run` boots a fresh machine from the image that ships with the package, runs one command
in it, and exits with the command's status. Without a command it starts a shell. `-v` mounts a
host directory or image file in the guest, and `--network nat` gives the guest the host's
network:

```sh
npx lowland run -v ./src:/work -w /work sh -c 'wc -l *.c'
```

Run `npx lowland run --help` for the other options.

## In Node.js

Save this as `hello.mjs`.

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

```sh
node hello.mjs
```

It prints a line that starts with `Linux` and ends with `wasm GNU/Linux`. `uname` ran inside the
machine, and the machine shut down when `await using` went out of scope. Without that, a running
machine keeps Node.js running.

The image provides BusyBox and apk. The example mounts it read-only.
For a private writable root, follow [Files and storage](files-and-storage.md).
To boot [your own software](your-own-software.md), replace `rootImage()`
with storage for your own disk.

## In a web page

The same code runs in a browser, except that Safari does not support `await using` yet. There,
call `await machine[Symbol.asyncDispose]()` in a `finally` block. The page must be
[cross-origin isolated](https://developer.mozilla.org/en-US/docs/Web/API/Window/crossOriginIsolated),
because the machine's workers share memory, and browsers only allow that on isolated pages.
With Vite, add the headers to the dev server:

`vite.config.js`

```js
import { defineConfig } from "vite";

const headers = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({ server: { headers }, preview: { headers } });
```

Use the same imports in a module script. The browser downloads
the kernel, the guest agent and the selected root image on demand. [Hosting](hosting.md) covers
production headers, other bundlers and pages without a bundler.

## What happened

`bootMachine()` started a kernel with one CPU. Its devices are a virtual
disk and the guest agent. The agent supplies an initramfs with a program
that Linux runs as PID 1. `agent.init(machine)` waits for it to accept
requests. The host then mounts the only disk at `/system`, makes that
filesystem the new root and starts `uname`. [The layers beneath](layers.md)
shows how to use your own init.

## Guides

- [Running programs](running-programs.md) covers subprocesses, terminals and time limits.
- [Files and storage](files-and-storage.md) explains sharing files and keeping data between runs.
- [Networking](networking.md) connects guests to one another and the outside world.
- [Your own software](your-own-software.md) covers packages, the SDK and building images.
- [What runs](what-runs.md) explains which Linux features programs can use.
- [The layers beneath](layers.md) covers devices and custom boot sequences.
- [Hosting](hosting.md) covers browser headers, bundlers and static servers.
- [How it works](how-it-works.md) follows a program from JavaScript into Linux.
- [The security model](security-model.md) describes the isolation boundary.

## Look something up

- [Recipes](recipes.md) for streaming, files, mounts, networking and images
- [Image options](images.md) for JavaScript, the command line and Nix
- [API reference](../reference/README.md) generated from the library source
- [Common questions](faq.md) and [troubleshooting](troubleshooting.md)
