#!/bin/sh
# usage: spec-run.sh <label> [--trace]; runs site-live's install test, optionally logging the page's /static fetches
f=packages/browser-tests/tests/site-live.spec.js
if [ "$2" = --trace ]; then cp $f /tmp/spec.bak
  sed -i 's|^  const rootfsRequests = \[\];|&\n  page.context().on("response", (r) => { if (/static/.test(r.url())) console.log(`TRACE ${Date.now()} ${r.status()} by=${r.request().serviceWorker() ? "sw" : "page"} fromSW=${r.fromServiceWorker()} ${new URL(r.url()).pathname.replace(/[a-z0-9]{32}/, "HASH")}`); });|' $f; fi
nix develop .#checks.x86_64-linux.browser-tests-check-site-live -c pnpm --filter=@lowland/browser-tests test --project=site-live --reporter=line -g 'blank persistent' > /tmp/spec-$1.log 2>&1
echo "$1 exit=$?"
[ "$2" = --trace ] && cp /tmp/spec.bak $f
sed 's/\x1b\[[0-9;?]*[A-Za-z]//g' /tmp/spec-$1.log > /tmp/spec-$1.txt
