# Browser tests

This package boots the packaged `lowland/guest` runtime in Playwright's
Chromium, Firefox, and WebKit builds. The server supplies the COOP and COEP
headers required by shared WebAssembly memory. The workspace packages come
from their `dist/` builds, and the images the scenarios boot come from the
test assets; the tests do not fetch anything else at runtime.

## Running

From a checkout:

```console
pnpm artifacts && pnpm -r build    # once, from the repository root
pnpm --filter=@lowland/browser-tests test --project=chromium
```

The server reads images from `$LOWLAND_TEST_ASSETS`, or builds each from
recipes on first use when it is unset. The build starts from the seed that
[Contributing](../../contributing.md#building-and-running) describes.

`playwright.config.js` has one project per engine, plus two Chromium-only
projects with their own served roots:

- `service-worker` exercises the site's service worker, served from
  `apps/site/service-worker.js`.
- `site-live` runs against the built site (`node server.js --site`), installing
  from the candidate apk repository rather than production. It reads both from
  `apps/site/dist` and `apk` in the repository root. To make them, run
  `npm run --prefix apps/site build` and `node scripts/apk-repository.ts apk`.

CI runs every project on Ubuntu, with the browsers that
`playwright install --with-deps` gets.
