#!/usr/bin/env bash
# The demo: [NPM=NODE-RELEASE] build.sh VSCODE-TREE NODE-ROOT PROJECT OUT [ports]
# With "ports" it is for local.mjs, else for serve.mjs. bundle.mjs says why.
set -euo pipefail
cd "$(dirname "$0")/../../.."
[ "${5-}" = ports ] && broken= || broken='Markdown preview, '
HINT='Try: code .   Then open src/main.ts, search, or open a terminal (Ctrl+`) and run: npm install is-odd
Known to break: npm audit and npm login, '"$broken"'and in Firefox a second VS Code pane.' \
  PROJECT=$3 experiments/code/image.sh "$1" "$2"
node experiments/code/portal/bundle.mjs experiments/windows/build/host experiments/windows/build/relay "$4" "${5-}"
[ "${5-}" = ports ] || exit 0
# A webview, such as the Markdown preview, is a page with a service worker of
# its own. Browsers fetch such a script past the pane's service worker, so the
# pane's host has the three files itself, at the path that VS Code asks for.
# They belong to this version of VS Code.
version=$(node -p 'const { quality, commit } = require(process.argv[1]); `${quality}-${commit}`' "$(realpath "$1/product.json")")
webview=out/vs/workbench/contrib/webview/browser/pre
install -Dm644 -t "$4/relay/$version/static/$webview" "$1/$webview"/{index.html,fake.html,service-worker.js}
