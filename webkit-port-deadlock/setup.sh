#!/bin/bash
# setup.sh: run in the checkout's root, with node_modules installed and no changes of your own in packages/lowland.
# Builds main and the first choice into /tmp/ab, and gathers the three browsers in /tmp/browsers.
set -e
here=$(dirname "$(realpath "$0")")
build() {
  nix develop -c pnpm --filter lowland build
  rm -rf /tmp/ab/$1; mkdir -p /tmp/ab/$1
  cp -r packages/lowland/{dist,vmlinux.wasm,agent.cpio} /tmp/ab/$1/
}
nix run .#artifacts
build main
git apply "$here/first-choice.patch"
trap 'git apply -R "$here/first-choice.patch"' EXIT
build fix
python3 "$here/variants.py"
mkdir -p /tmp/browsers
for engine in chromium firefox webkit; do
  cp -Pf "$(nix develop .#checks.x86_64-linux.browser-tests-check-$engine -c printenv PLAYWRIGHT_BROWSERS_PATH)"/* /tmp/browsers/
done
