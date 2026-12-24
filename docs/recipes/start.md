# Get started

[Recipes](README.md) · [API reference](../reference/README.md)

## From the command line

You need Node.js 24.20 or later on 24.x, or 26.7 or later.

```sh
npx lowland run uname -a
npx lowland run -v ./src:/work -w /work sh -c 'wc -l *.c'
npx lowland run --network nat sh -c 'apk add python3 && python3 -V'
```

Each command boots a fresh machine and exits with the program's status. Leave
the program out to get a shell. `npx lowland run --help` lists the options.

## In Node.js

```sh
npm install lowland
```

Save this as `hello.mjs` and run `node hello.mjs`.

```js
import { blockDevice, bootMachine, guestAgent, MountFlags } from "lowland";
import { rootImage } from "lowland/image";

const agent = guestAgent();
const disk = blockDevice(await rootImage(), { serial: "system" });
await using machine = await bootMachine({ cpus: 1, devices: [agent, disk] });
const guest = await agent.init(machine);

await guest.fs.mkdir("/system");
await guest.mount("/dev/disk/by-id/virtio-system", "/system", {
  type: "erofs",
  flags: MountFlags.RDONLY,
});
await guest.enterRoot("/system");
await guest.mount("tmpfs", "/tmp", { type: "tmpfs", data: "mode=1777" });

const result = await guest.run(["uname", "-a"]);
console.log(new TextDecoder().decode(result.stdout));
```

The bundled image has BusyBox and `apk`. This mounts it read-only, with a
writable `/tmp`. The other recipes continue from this `guest`.

The machine stops when `await using` goes out of scope, and `machine.close()`
does the same. Without either, it keeps Node.js running.

## Make the whole root writable

Replace the lines from `mkdir("/system")` to `enterRoot("/system")`. New and
changed files go to memory and disappear with the machine.

```js
await guest.fs.mkdir("/base");
await guest.mount("/dev/disk/by-id/virtio-system", "/base", {
  type: "erofs",
  flags: MountFlags.RDONLY,
});
await guest.fs.mkdir("/rw");
await guest.mount("tmpfs", "/rw", { type: "tmpfs" });
await guest.fs.mkdir("/rw/upper", { recursive: true });
await guest.fs.mkdir("/rw/work", { recursive: true });
await guest.fs.mkdir("/system");
await guest.mount("overlay", "/system", {
  type: "overlay",
  data: "lowerdir=/base,upperdir=/rw/upper,workdir=/rw/work",
});
await guest.enterRoot("/system");
```

To keep the changes, mount a writable ext4 disk at `/rw` instead of the
`tmpfs`. To stack another read-only layer on top of the base, mount it and use
`lowerdir=/packages:/base`. The leftmost layer wins.

## In a web page with Vite

The page needs two headers. With them, the Node.js code above works in a
module script.

`vite.config.js`

```js
import { defineConfig } from "vite";

const headers = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({ server: { headers }, preview: { headers } });
```

With Vite 7, also add `optimizeDeps: { exclude: ["lowland"] }`.

Your production server needs the same headers. Cloudflare Pages and Netlify
read them from `public/_headers`:

```text
/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
```

Other bundlers work if they emit files referenced by
`new URL("…", import.meta.url)`. See [the browser limits](../limits.md#browsers-and-nodejs).

## In a web page without a bundler

Serve `node_modules` from the page's own origin, with the same headers.

```html
<script type="importmap">
  {
    "imports": {
      "lowland": "/node_modules/lowland/dist/index.js",
      "lowland/machine": "/node_modules/lowland/dist/machine/index.js",
      "lowland/devices": "/node_modules/lowland/dist/devices/index.js",
      "lowland/guest": "/node_modules/lowland/dist/guest/index.js",
      "lowland/image": "/node_modules/lowland/dist/image/index.js",
      "lowland/network": "/node_modules/lowland/dist/network/index.js",
      "lowland/browser": "/node_modules/lowland/dist/browser/index.js"
    }
  }
</script>
```
