# Browser tests

This package boots the packaged `lowland` runtime in Playwright's
Chromium, Firefox, and WebKit builds. The server supplies the COOP and COEP
headers required by shared WebAssembly memory. The `lowland` package comes
from its `dist/` build and `assets/`. The scenarios boot BusyBox, or one of the
kernel probes in `packages/lowland/test/kernel`.

## Running

From a checkout:

```console
pnpm artifacts && pnpm -r build    # once, from the repository root
pnpm --filter=@lowland/browser-tests check
pnpm --filter=@lowland/browser-tests test --project=chromium
```

The server builds the images from recipes before it starts to listen. They are
kept in `~/.cache/lowland/build`, so only the first run takes long. The site's
projects still build `.#test-assets` with Nix, or read `$LOWLAND_TEST_ASSETS`.

`playwright.config.ts` has one project per engine, plus projects with their
own served roots:

- `service-worker` exercises the site's service worker.
- `site-live` runs against the built site (`node server.ts --site`), installing
  from a repository of the site's own packages, signed with a test key, rather
  than production. `site-live-firefox` runs the same spec in Firefox. The `site`
  project builds both before either starts. Add `--no-deps` to use what is there.
- `port` boots the porting template in Chromium using its Vite development and
  preview servers. `nix build .#checks.x86_64-linux.template-port-browser`
  prepares the template with this checkout's npm package and guest image.
  For a direct Playwright run, first build the image and install dependencies
  in `templates/port` as described in its README.

Each project is an ordinary flake check that runs the same `pnpm test` in the
Nix build sandbox, with nixpkgs' browser builds and only the assets it needs:

```console
nix build .#checks.x86_64-linux.browser-tests-check-chromium -L
```

The browser builds belong to one Playwright release, so the check fails early
if the `@playwright/test` version in the pnpm catalog differs from nixpkgs'
`playwright-driver`.

## Headless graphics

The checks use nixpkgs' Mesa EGL vendor and DRI drivers with software
rendering. This keeps the browser environment independent of host GPU drivers
and works on GitHub's Ubuntu runners, inside the Nix sandbox, and on NixOS
without relying on `/run/opengl-driver`.
