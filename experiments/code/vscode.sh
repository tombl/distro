#!/usr/bin/env bash
# Makes the VS Code tree for image.sh from a code-server release's lib/vscode:
#   experiments/code/vscode.sh CODE-SERVER/lib/vscode OUT
# The JavaScript is untouched. Programs for other machines go, and the native
# modules and ripgrep that default.nix builds take their place.
set -euo pipefail
from=$(realpath "$1") out=$(realpath -m "$2")
cd "$(dirname "$0")/../.."
. experiments/code/nix.sh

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
# code-server's remote CLI looks for its own release's folders. This is the same
# script for a tree on its own, by the name that `code` runs.
sed -e '/^ROOT=/d' -e 's/^VSROOT=/ROOT=/' -e 's/\$VSROOT/$ROOT/' -e 's/"code-server"/"code"/' \
  -e 's|^"${NODE_EXEC_PATH[^"]*"|"$ROOT/node"|' \
  "$from/bin/remote-cli/code-server" >"$out/bin/remote-cli/code"
chmod 755 "$out/bin/remote-cli/code"
du -sh "$out"
