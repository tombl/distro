#!/bin/sh
# A page in a pane cannot register a service worker: the browser fetches the
# script from the pane's own origin, not from the guest. VS Code's webviews need
# one. Run this in the workspace's Terminal; the pane should say "registered".
dir=$(mktemp -d)
echo 'addEventListener("fetch", () => {});' >"$dir/worker.js"
cat >"$dir/index.html" <<'HTML'
<!doctype html><body>waiting<script>
fetch("worker.js").then((r) => r.status).then((status) =>
  navigator.serviceWorker.register("worker.js", { scope: "./sub/" }).then(
    () => (document.body.textContent = "registered"),
    (e) => (document.body.textContent = `fetch() of the script: ${status}. register(): ${e.message}`)));
</script>
HTML
httpd -p 9777 -h "$dir"
exec view http://localhost:9777/
