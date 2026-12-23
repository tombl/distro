# Working on the boot page

Run `pnpm install` at the repo root. For a local boot, copy these three files
from a matching build into the checkout.

```text
packages/lowland/assets/vmlinux.wasm
packages/lowland/assets/agent.cpio
apps/site/assets/rootfs.erofs
```

On a machine with Nix, `pnpm --filter @lowland/site artifacts` prepares
all three. The site image contains the graphical workspace. The base image
in `packages/lowland/assets` has a different userspace.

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
server after replacing them or editing the Lowland library. Changes inside
Linux, including the workspace and guest apps, require an updated site image.

## Build a static site

```sh
pnpm --filter lowland build
pnpm --filter @lowland/site build
```

Both commands run without Nix once the files above are in place. The output
is in `apps/site/dist`. The dev server provides the isolation headers and
separate guest origins that a generic static file server would lack.
