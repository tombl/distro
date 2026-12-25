#!/usr/bin/env bash
# The demo for one origin: build.sh VSCODE-TREE NODE-ROOT PROJECT OUT
set -euo pipefail
cd "$(dirname "$0")/../../.."
HINT='Try: code .   Then open src/main.ts, search, or open a terminal (Ctrl+`) and run: node src/count.js
Known to break: Markdown preview, and a second VS Code pane in Firefox. Untested: installing extensions.' \
  PROJECT=$3 experiments/code/image.sh "$1" "$2"
node experiments/code/portal/bundle.mjs experiments/windows/build/host experiments/windows/build/relay "$4"
