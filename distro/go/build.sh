# shellcheck shell=bash
set -euo pipefail
: "${out:?}" "${ports:?}" "${source:?}"

# Cross-build the guest tools with the same sources as the native SDK.
export GOARCH=wasm GOOS=linux CGO_ENABLED=0 GOCACHE="$TMPDIR/go-cache"
export GOENV=off GOFLAGS="" GOTOOLCHAIN=local GOPROXY=off
root=$(go env GOROOT)
host=$(go env GOHOSTOS)_$(go env GOHOSTARCH)
export GOROOT="$out/usr/lib/go"
mkdir -p "$out/bin" "$GOROOT"/{bin,pkg/tool/linux_wasm}
cp -r "$root"/{src,lib,VERSION,go.env} "$source/LICENSE" "$GOROOT/"
cp -r "$root/pkg/include" "$GOROOT/pkg/"
chmod -R u+w "$GOROOT"
cd "$GOROOT"

# Use the bootstrap tools only while compiling. Keep the host's dynamic
# loader and Nix interpreter paths out of the installed toolchain.
ln -s "$root/pkg/tool/$host" "pkg/tool/$host"
sed -i 's|^const DefaultGO_LDSO = .*$|const DefaultGO_LDSO = ""|' src/internal/buildcfg/zbootstrap.go

# cmd/go uses its own vendor tree. Require the exact x/sys release and sum
# already selected by this Go distribution before using our port.
module=golang.org/x/sys
version=$(awk -v m="$module" '$1=="#" && $2==m{print $3}' src/cmd/vendor/modules.txt)
sum=$(awk -v m="$module" -v v="$version" '$1==m && $2==v{print $3}' "$ports/ports.txt")
grep -Fqx "$module $version $sum" src/cmd/go.sum
rm -r "src/cmd/vendor/$module"
cp -r "$ports/$module@$version/." "src/cmd/vendor/$module"

# The compiler and the module index have portable readers for platforms
# without mmap. The telemetry sidecar also needs unsupported process flags.
base=src/cmd/compile/internal/base
mm=src/cmd/go/internal/mmap
substituteInPlace "$base/mapfile_mmap.go" "$mm/mmap_unix.go" \
  --replace-fail '//go:build unix' '//go:build unix && !(linux && wasm)'
substituteInPlace "$base/mapfile_read.go" \
  --replace-fail '//go:build !unix' '//go:build !unix || (linux && wasm)'
substituteInPlace "$mm/mmap_other.go" \
  --replace-fail '(js && wasm)' '((js || linux) && wasm)'
substituteInPlace src/cmd/vendor/golang.org/x/telemetry/internal/telemetry/dir.go \
  --replace-fail 'const DisabledOnPlatform = false ||' 'const DisabledOnPlatform = (runtime.GOOS == "linux" && runtime.GOARCH == "wasm") ||'

for tool in go gofmt asm buildid compile link pack vet test2json cover; do
  dir=pkg/tool/linux_wasm
  case "$tool" in
  go | gofmt)
    dir=bin
    ln -s "../usr/lib/go/bin/$tool" "$out/bin/$tool"
    ;;
  esac
  go build -trimpath -ldflags '-s -w -buildid=' -o "$dir/$tool" "cmd/$tool"
done
rm "pkg/tool/$host"
substituteInPlace go.env --replace-fail 'GOTOOLCHAIN=auto' 'GOTOOLCHAIN=local'
echo CGO_ENABLED=0 >>go.env

# Keep the standard library sources for go build, without the compiler's
# own source, test fixtures or object files from other architectures.
chmod -R u+w "src/cmd/vendor/$module"
rm -r src/cmd
find src -type d -name testdata -prune -exec rm -r {} +
find src -name '*_test.go' -delete
find src -name '*.syso' ! -name '*_linux_wasm.syso' -delete
grep -RIlZ '^#!/nix/store/' src lib | xargs -0 -r sed -i '1s|^#!/nix/store/[^/ ]*/bin/|#!/bin/|'
