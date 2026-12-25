# Working on the boot page

Run `pnpm install` at the repo root, and put the kernel and the guest agent in
place. `pnpm artifacts` builds them with Nix, and the images Lowland ships from
recipes. Without Nix, copy them from a matching build or the `lowland` npm
package.

```text
packages/lowland/assets/vmlinux.wasm
packages/lowland/assets/agent.cpio
```

Everything else here builds with Node. [rootfs.ts](rootfs.ts) describes the
live system's image, and [packages.ts](packages.ts) the packages that a live
and an installed system share. Lowland's own packages come from
`https://cache.low.land/`, or are compiled here when it doesn't have them.
The compiler comes from there too, unless `pnpm artifacts` has put it in
`~/.cache/lowland/build`.

## Edit and reload

```sh
cd apps/site
pnpm dev
```

Open [the live system](http://localhost:4321/?live=1). The server reads
HTML and public files from the checkout. TypeScript watches the boot page,
disk worker and service worker. Save, then reload when ready to lose the
temporary Linux session. Use [the normal boot URL](http://localhost:4321/)
to exercise installation and the service worker. An installed copy serves
its own boot files until you return to the live URL.

The kernel, initramfs and guest image stay fixed across edits. Restart the
server after replacing them or editing the Lowland library. It builds the
image again if anything inside Linux has changed, such as the workspace, a
guest app or the documentation.

## Build a static site

```sh
pnpm --filter lowland build
pnpm --filter @lowland/site build
```

The output in `apps/site/dist` is what low.land serves. The dev server provides
the isolation headers and separate guest origins that a generic static file
server would lack.

## Build the package repository

```sh
node scripts/apk-repository.ts repository
```

This needs the site built. It writes every package that `assets.low.land/apk`
serves, with an unsigned index. CI signs the index with
[apk-sign.ts](../../scripts/apk-sign.ts) and uploads it with
[publish-packages.sh](../../.github/scripts/publish-packages.sh).
