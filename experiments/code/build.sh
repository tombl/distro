#!/usr/bin/env bash
# Builds the demo bundle, OUT/lowland-vscode, from the files that CI made:
#   experiments/code/build.sh ARTIFACTS WORK OUT
# ARTIFACTS has the "packages" and "bootstrap" artifacts of run 51764109680.
# WORK keeps downloads and what is unpacked. Needs Nix, pnpm, Node, zstd, curl.
set -euo pipefail
artifacts=$(realpath "$1") work=$(realpath -m "$2") out=$(realpath -m "$3")
cd "$(dirname "$0")/../.."
files=$PWD/handover/files
step() { echo "== $(date +%T) $*"; }

step sources
mkdir -p "$work"/{downloads,finished,code-server,node-root,npm-root/usr}
fetch() { # URL SHA256
  local file=$work/downloads/${1##*/}
  [ -e "$file" ] || curl -sSfL -o "$file.part" "$1" && { [ ! -e "$file.part" ] || mv "$file.part" "$file"; }
  echo "$2  $file" | sha256sum -c --quiet
}
fetch https://github.com/coder/code-server/releases/download/v4.151.0/code-server-4.151.0-linux-amd64.tar.gz \
  91df6a8166151ff511b353a9e6b55eb07ac510c72f22d1ec2b6283e97a3bdd1a
fetch https://nodejs.org/dist/v26.15.1/node-v26.15.1-linux-x64.tar.xz \
  382e7f8a496c242fcfa2063d23d7904cb5b0629a6cb059e26548f047511e41ae
# Unpacks once.
unpack() { # NAME COMMAND...
  local done=$work/downloads/$1.unpacked
  shift
  [ -e "$done" ] || { "$@" && touch "$done"; }
}
unpack code-server tar -xzf "$work"/downloads/code-server-*.tar.gz -C "$work/code-server" --strip-components=1
unpack npm tar -xJf "$work"/downloads/node-*.tar.xz -C "$work/npm-root/usr" --strip-components=1 \
  --wildcards '*/bin/np[mx]' '*/lib/node_modules/npm'
unpack node tar -xJf "$files/node-26.15.1-wasm32-dynamic-small-icu.tar.xz" -C "$work/node-root"
unpack project tar --zstd -xf "$files/hello.tar.zst" -C "$work"
unpack packages tar --zstd -xf "$artifacts/packages/packages.tar.zst" -C "$work/finished"

step pages
export LOWLAND_FINISHED=$work/finished LOWLAND_FETCHED=$work/fetched LOWLAND_BUILT=$work/built
[ -e node_modules ] || pnpm install --frozen-lockfile
install -Dm644 -t packages/lowland/assets "$artifacts"/bootstrap/{vmlinux.wasm,agent.cpio}
node packages/lowland/ci/packages.ts seed "$artifacts/bootstrap/seed.erofs"
pnpm --filter=lowland build
# Its last step runs apk, which has the old program format: this kernel gives ENOEXEC.
rm -rf experiments/windows/build
pnpm --filter=@lowland/windows-tests build || echo "expected: the test images are not built"
for file in host/{index.html,boot.js,client.js,http.js,window.js,display/display.js} relay/_bridge_sw.js; do
  [ -s "experiments/windows/build/$file" ] || { echo "no $file" >&2; exit 1; }
done

step guest
experiments/code/vscode.sh "$work/code-server/lib/vscode" "$work/guest-tree"
rm -rf "$out/lowland-vscode"
mkdir -p "$out/lowland-vscode/public"
NPM=$work/npm-root experiments/code/portal/build.sh "$work/guest-tree" "$work/node-root" "$work/hello" \
  "$out/lowland-vscode/public" ports
cp experiments/code/portal/local.mjs "$out/lowland-vscode/serve.mjs"
step "done: node $out/lowland-vscode/serve.mjs 5900"
