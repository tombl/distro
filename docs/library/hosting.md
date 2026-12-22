# Hosting

[Library](README.md) · [Manual](../README.md)

A machine needs shared WebAssembly memory and a worker per task. Node.js always has both. A
browser gives them only to pages that are cross-origin isolated, and only starts workers from
the page's own origin. This chapter covers what that asks of your server and your build.

## The headers

Serve the page, and everything it loads, with:

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

Check with `crossOriginIsolated` in the page's console. If it is `false`, `bootMachine()` fails
when it creates shared memory. Look at the document's response headers in the network panel.

The headers have a cost beyond Lowland. The page can no longer load cross-origin resources,
such as images, scripts or iframes, unless their servers opt in with CORS or
`Cross-Origin-Resource-Policy`. An image you serve from another origin needs
`Access-Control-Allow-Origin`. The page also loses its `window.opener` relationship with
cross-origin popups, which breaks some OAuth popup flows. If that matters, isolate only the
part of the site that boots machines.

Static hosts such as Cloudflare Pages and Netlify read headers from a `_headers` file:

`_headers`

```text
/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
```

In a Vite project, put it in `public/` so the build copies it. Elsewhere, set the headers in
the server configuration.

## Bundlers

The package finds its assets with `new URL(..., import.meta.url)`: the kernel's
`vmlinux.wasm` and worker script, the guest agent's `agent.cpio`, and the image's
`rootfs.erofs`. Bundlers that understand that pattern emit them as assets. Each entry point
refers only to its own: `lowland/machine` to the kernel, `lowland/guest` to the agent, and
`lowland/image` to the image. The root import combines machine and guest.
A custom image needs no import from `lowland/image`, so the bundled root
stays out of the application build.

Vite 8 needs only the headers, as in the [Quick start](README.md#in-a-web-page). Vite 7's
dev server breaks these URLs when it pre-bundles dependencies, and the machine fails to boot.
Exclude the package:

```js
optimizeDeps: { exclude: ["lowland"] },
```

With any other bundler, check that the build output contains those files, and that the
built page boots.

## No bundler

Serve `node_modules`, or a copy of it, from the page's origin and map the entry points you
import:

```html
<script type="importmap">
  {
    "imports": {
      "lowland": "/node_modules/lowland/dist/index.js",
      "lowland/machine": "/node_modules/lowland/dist/machine/index.js",
      "lowland/devices": "/node_modules/lowland/dist/devices/index.js",
      "lowland/guest": "/node_modules/lowland/dist/guest/index.js",
      "lowland/image": "/node_modules/lowland/dist/image/index.js"
    }
  }
</script>
```

Don't map the package to a CDN. The kernel starts workers from the script next to its own
module, and a cross-origin worker fails with a `SecurityError` at boot.

## Downloads

`bootMachine` loads the kernel. The agent and bundled root image have
separate assets. For an application image, fetch the file where you host
it and supply the resulting storage to `blockDevice`.

```js
import { blobStorage, blockDevice } from "lowland/devices";

const response = await fetch("/runner.erofs");
if (!response.ok) throw new Error(`Image download failed (${response.status})`);
const disk = blockDevice(blobStorage(await response.blob()));
```

Check that a missing image returns an error. Some development servers
return the application's HTML for unknown paths, which fails at mount time.

## Memory

Each machine reserves its own kernel memory and grows it as needed, up to 4 GiB, and each guest
process has a memory of its own. Browsers limit how much WebAssembly memory a tab can hold.
Many machines in one tab, or a guest that allocates heavily, can run into that limit long
before the device runs out of RAM. Shut down machines you are done with, so their memory is freed.

## Node.js

The package needs Node.js 24.20 or a later 24 release, or Node.js 26.7 or later. Earlier
releases mishandle a TCP connection that the guest closes in one direction only.

There are no headers and nothing to copy. The packages read their assets from `node_modules`,
and workers are `worker_threads`. In Node.js, `fileStorage()` from `lowland/node` reads a path, a `file:` URL or an
open `FileHandle` from disk as the guest needs blocks, so a large image is never in memory
whole. It does not close a `FileHandle` you pass, so close it after the machine has ended.

A running machine keeps the event loop alive. A script that never shuts down its machine never
exits.

Two features need host capabilities only Node.js has: `NodeFS` for host directories, from
[Files and storage](files-and-storage.md#sharing-a-host-directory), and real TCP from
[Networking](networking.md#in-nodejs).

[Next · How it works](how-it-works.md)
