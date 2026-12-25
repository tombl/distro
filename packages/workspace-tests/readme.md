# Guest windows

This is the browser harness for the [guest apps](../../apps/site/src/windows/readme.md).
Start at the repository root, with the kernel and guest agent
[in place](../../contributing.md#building-and-running).

```sh
pnpm install
pnpm --filter=lowland build
pnpm --filter=@lowland/workspace-tests start
```

This builds the images the first time, and again when a guest app changes.

Open [localhost:5590](http://localhost:5590/).
Refreshing starts a fresh VM and discards its
writable layer.

## What boots

The browser loads Linux, shows the boot log and passes a display address to
`/etc/session`. That executable presents the first and only top-level view.
The same host runs all three images, which [images.ts](images.ts) describes.

| Image | Purpose |
| --- | --- |
| [Tiles](http://localhost:5590/) | Minimal manager with Notes and System |
| [Notes](http://localhost:5590/?image=notes) | A single app as the whole session |
| `bare.erofs` | Test fixture for the display protocol without the demo session |

The small [guest fixtures](guest) exercise plain forms, multiple managers
and nested displays.

## Networking and tests

The harness serves the boot page on port 5590, with relays for guest ports
8080 and 8081 on 5591 and 5592. The browser needs a secure context. Use
localhost for development. The local server also allocates eight ephemeral
relay origins. Each is leased to one dynamic guest port until its last
view closes. A subsequent process may reuse browser storage on that origin.
Keep durable state in Linux. A deployment can supply its own comma-separated
`ORIGINS` list, in the same order, with a different number of dynamic origins.

Run the browser checks from the repository root. Substitute `firefox` or
`webkit` for `chromium` to change engine.

```sh
pnpm --filter=@lowland/workspace-tests build
pnpm --filter=@lowland/workspace-tests test --project=chromium
```

The [browser tests](tests) run real commands inside the guest. They cover the display.
