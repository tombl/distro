# shellcheck shell=bash
set -euo pipefail
: "${out:?}" "${fixtures:?}" "${maxPages:?}" "${STRIP:?}"

export HOME=$TMPDIR/home ZIG_GLOBAL_CACHE_DIR=$TMPDIR/zig-cache
mkdir -p "$HOME" "$out/usr/bin" greeter mixed

# Start from an unmodified project. An explicit host build must still run.
(
  cd greeter
  zig init
  zig build -j"$NIX_BUILD_CORES"
  install -m755 zig-out/bin/greeter.wasm "$out/usr/bin/greeter"
  zig build -j"$NIX_BUILD_CORES" -Dtarget=native
  zig-out/bin/greeter | grep -F 'zig build test'
)

# Consume that project as a hashed dependency with no network or source
# archive available during the build. Build a generator for the host and
# link C into the guest executable.
tar -czf greeter.tar.gz greeter/{build.zig,build.zig.zon,src}
cd mixed
zig init
cp "$fixtures"/*.{zig,c,cc} .
zig fetch --save=greeter ../greeter.tar.gz
rm ../greeter.tar.gz
cp build.zig.zon original.zon
for mode in Debug ReleaseSafe; do
  zig build -j"$NIX_BUILD_CORES" -Doptimize="$mode"
  cmp original.zon build.zig.zon
  install -m755 zig-out/bin/zig-smoke.wasm "$out/usr/bin/zig-smoke-$mode"
done

for exe in "$out"/usr/bin/*; do
  # Debug information refers to the SDK's source tree on the build host.
  "$STRIP" --strip-debug "$exe"
  wasm-objdump -x "$exe" >headers
  grep -F "max=$maxPages shared <- env.memory" headers
  # LLD can leave references to unavailable libc functions as Wasm imports.
  if grep ' <- env\.' headers | grep -v ' <- env\.memory$'; then
    echo "unexpected imports in $exe" >&2
    exit 1
  fi
  # Slots 1 and 2 are signal dispositions, never function pointers.
  grep -E 'table=0 count=[0-9]+ - init i32=3$' headers
done

# The short Linux target defaults to musl and needs the same CPU features.
echo 'pub fn main() void {}' >short.zig
zig build-exe -target wasm32-linux short.zig
if zig build-exe -target wasm32-linux-musl --import-table short.zig 2>err; then
  echo 'the guest must supply an exported function table' >&2
  exit 1
fi
grep -E 'import-table.*export-table|export-table.*import-table' err
