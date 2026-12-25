#!/usr/bin/env bash
# The demo: [NPM=NODE-RELEASE] build.sh VSCODE-TREE NODE-ROOT PROJECT OUT [ports]
# With "ports" it is for local.mjs, else for serve.mjs. bundle.mjs says why.
set -euo pipefail
cd "$(dirname "$0")/../../.."
HINT='Try: code .   Then open src/main.ts, search, or open a terminal (Ctrl+`) and run: npm install is-odd
Known to break: npm audit and npm login, Markdown preview, and in Firefox a second VS Code pane.' \
  PROJECT=$3 experiments/code/image.sh "$1" "$2"
node experiments/code/portal/bundle.mjs experiments/windows/build/host experiments/windows/build/relay "$4" "${5-}"
