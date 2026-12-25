#!/usr/bin/env bash
# Makes the VS Code tree for image.sh from a code-server release's lib/vscode:
#   experiments/code/vscode.sh CODE-SERVER/lib/vscode OUT
# The JavaScript is untouched. Programs for other machines go, and the native
# modules and ripgrep that default.nix builds take their place.
set -euo pipefail
from=$(realpath "$1") out=$(realpath -m "$2")
cd "$(dirname "$0")/../.."
build() { nix build --log-format raw --no-link --print-out-paths -f experiments/code "$1" 2>/dev/null; }

chmod -R u+w "$out" 2>/dev/null || true
rm -rf "$out"
mkdir -p "$out"
# Copilot's runtime is a 190 MB Linux program, and its extension needs it.
tar -C "$from" -c \
  --exclude='*.map' --exclude='*.node' --exclude='*.so' --exclude='*.dll' --exclude='*.exe' \
  --exclude=./node --exclude=./extensions/copilot \
  --exclude='./node_modules/@microsoft/copilot-sdk-linux-x64' \
  --exclude='./node_modules/@vscode/sandbox-runtime/vendor' \
  --exclude='./node_modules/@vscode/ripgrep-universal/bin' \
  . | tar -C "$out" -x
cp -r "$(build addons)/." "$out/node_modules/"
chmod -R u+w "$out"
# The loader looks for bin/linux-<process.arch>.
install -D "$(build ripgrep)/bin/rg" "$out/node_modules/@vscode/ripgrep-universal/bin/linux-wasm32/rg"
# What runs in Node, and not the pages.
find "$out/out" "$out/extensions" "$out/node_modules" -type f -name '*.[cm]js' -o -type f -name '*.js' |
  grep -vE '/(browser|webview-out|preview-out|markdown-editor-out|notebook-out|@xterm|worker)/|web\.main|/typescript/lib/' |
  xargs grep -lE '\\[pP]\{' | xargs node experiments/code/properties.mjs >/dev/null
du -sh "$out"
