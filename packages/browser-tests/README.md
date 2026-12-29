# Browser tests

This package boots `lowland/guest` in Playwright's Chromium, Firefox, and WebKit
builds. Vite bundles the page as it does the site, and serves it with the COOP
and COEP headers that shared WebAssembly memory needs.

## Running

From a checkout with the kernel, the guest agent and the seeds, as
[Contributing](../../contributing.md#building-and-running) describes:

```console
pnpm --filter=@lowland/browser-tests test --project=chromium
```

The server builds each disk of [tests/disks.ts](tests/disks.ts) from recipes the
first time that the page asks for it.

`playwright.config.js` has one project per engine. The site's own tests, of its
service worker and of the systems it installs, are in
[apps/site/tests](../../apps/site/tests).

CI runs every project on Ubuntu, with the browsers that
`playwright install --with-deps` gets.
