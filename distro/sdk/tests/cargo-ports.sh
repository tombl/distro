#!/usr/bin/env bash
set -euo pipefail

export HOME=$PWD/home CARGO_HOME=$PWD/home/cargo
mkdir -p "$CARGO_HOME" src helper/src
cat >"$CARGO_HOME/config.toml" <<EOF
[source.crates-io]
replace-with = "vendor"
[source.vendor]
directory = "$REGISTRY"
EOF

cat >Cargo.toml <<'EOF'
[package]
name = "check-ports"
version = "0.1.0"
edition = "2024"

[dependencies]
helper = { path = "helper", optional = true }

[build-dependencies]
libc = "0.2"
EOF
cat >build.rs <<'EOF'
fn main() {
    assert_eq!(size_of::<libc::c_long>(), size_of::<usize>());
    assert_eq!(size_of::<libc::time_t>(), 8);
    assert_eq!(size_of::<libc::timespec>(), 16);
    assert_ne!(std::env::var("HOST").unwrap(), "wasm32-lowland-linux-musl");
}
EOF
cat >helper/Cargo.toml <<'EOF'
[package]
name = "helper"
version = "0.1.0"
edition = "2024"

[dependencies]
libc = "0.2"
EOF
cat >src/main.rs <<'EOF'
fn main() {
    #[cfg(feature = "helper")]
    helper::check();
    println!("ABI checked");
}
EOF
cat >helper/src/lib.rs <<'EOF'
pub fn check() {
    assert_eq!(size_of::<libc::c_long>(), size_of::<usize>());
    #[cfg(target_arch = "wasm32")]
    {
        assert!(cfg!(all(target_os = "linux", target_env = "musl", target_vendor = "lowland")));
        assert_eq!(size_of::<libc::time_t>(), 8);
        assert_eq!(size_of::<libc::timespec>(), 16);
        assert_eq!(libc::SYS_futex, 422);
    }
}
EOF

"$HOST_CARGO" generate-lockfile
cp Cargo.lock upstream.lock
"$HOST_CARGO" run --frozen --features helper
cargo build --locked --release --features helper
cargo tree --locked --features helper >guest-tree
test "$(grep -F 'libc v' guest-tree | grep -Fc '/nix/store/')" -eq 2
cargo tree --frozen --target "$HOST_TARGET" --features helper >host-tree
CARGO_BUILD_TARGET="$HOST_TARGET" cargo tree --frozen --features helper | cmp host-tree -
mkdir .cargo
printf '[build]\ntarget = "%s"\n' "$HOST_TARGET" >.cargo/config.toml
cargo tree --frozen --features helper | cmp host-tree -
cargo run --frozen --features helper
cargo tree --frozen --features helper --target "$TARGET" | cmp guest-tree -
rm .cargo/config.toml
if grep -F 'libc v' host-tree | grep -F '/nix/store/'; then
  echo "the explicit host target used a guest port" >&2
  exit 1
fi
: "${out:?missing output directory}"
mkdir -p "$out/usr/bin"
cp "target/$TARGET/release/check-ports" "$out/usr/bin/"
cargo install --frozen --path . --features helper --root "$PWD/installed"
cp installed/bin/check-ports "$out/usr/bin/installed-ports"
"$HOST_CARGO" run --frozen --features helper
cmp upstream.lock Cargo.lock

# An unlocked install starts without a previous resolve. The project's
# older patch must still win when selecting the libc port in the second pass.
(
  mkdir -p install/src install/user/src
  cd install
  cat >Cargo.toml <<'EOF'
[package]
name = "install-test"
version = "0.1.0"
edition = "2024"

[dependencies]
libc = "0.2"
cfg-if = "1"

[patch.crates-io]
cfg-if = { path = "user" }
EOF
  printf '[package]\nname = "cfg-if"\nversion = "1.0.0"\n' >user/Cargo.toml
  echo 'pub const LOCAL: bool = true;' >user/src/lib.rs
  echo 'fn main() { assert!(cfg_if::LOCAL && size_of::<libc::c_long>() == 4); }' >src/main.rs
  "$HOST_CARGO" generate-lockfile
  cp Cargo.lock original.lock
  cargo install --offline --path . --root "$PWD/root"
  cmp Cargo.lock original.lock
  cp root/bin/install-test "$out/usr/bin/"
)

# Exercise a missing checksum and a graph change without altering the real SDK.
export LOWLAND_RUST_PORTS=$PWD/ports CARGO_BUILD_TARGET=$TARGET
version=$(awk '/^name = "libc"$/ { getline; gsub(/"/, "", $3); print $3 }' Cargo.lock)
hash=$(awk '/^checksum =/ { gsub(/"/, "", $3); print $3 }' Cargo.lock)
dir=$LOWLAND_RUST_PORTS/libc/$version
mkdir -p "$dir"
touch "$LOWLAND_RUST_PORTS/libc/required"
# A host build dependency and an unused optional guest dependency need no port.
"$FRONTEND" --config "$CONFIG" build --frozen

expect_failure() {
  if "$FRONTEND" --config "$CONFIG" build --frozen --features helper >build.log 2>&1; then
    echo "accepted a broken port" >&2
    exit 1
  fi
  grep -F "$1" build.log || {
    cat build.log
    exit 1
  }
  cmp upstream.lock Cargo.lock
}
expect_failure 'no matching source port for libc'
cp -RL "$REGISTRY/libc-$version" "$dir/$hash"
chmod u+w "$dir/$hash/Cargo.toml"
cat >>"$dir/$hash/Cargo.toml" <<EOF
[dependencies.extra]
path = "$PWD/extra"
EOF
mkdir -p extra/src
touch extra/src/lib.rs
printf '[package]\nname = "extra"\nversion = "0.1.0"\n' >extra/Cargo.toml
expect_failure 'outside the upstream lock'
"$FRONTEND" --config "$CONFIG" build --frozen --target "$HOST_TARGET" --features helper

# Explicit selections take precedence even if the SDK's copy is broken.
unset CARGO_BUILD_TARGET
cp -RL "$REGISTRY/libc-$version" local
cp Cargo.toml original.toml
for kind in patch replace paths path; do
  cp original.toml Cargo.toml
  rm -f .cargo/config.toml
  case $kind in
  patch) printf '\n[patch.crates-io]\nlibc = { path = "local" }\n' >>Cargo.toml ;;
  replace) printf '\n[replace]\n"libc:%s" = { path = "local" }\n' "$version" >>Cargo.toml ;;
  paths) echo 'paths = ["local"]' >.cargo/config.toml ;;
  path)
    sed -i 's|libc = "0.2"|libc = { path = "local" }|' Cargo.toml
    sed -i 's|libc = "0.2"|libc = { path = "../local" }|' helper/Cargo.toml
    ;;
  esac
  "$HOST_CARGO" generate-lockfile
  cp Cargo.lock override.lock
  "$FRONTEND" --config "$CONFIG" tree --target "$TARGET" --frozen --features helper >override-tree
  grep -F "libc v$version ($PWD/local)" override-tree
  "$FRONTEND" --config "$CONFIG" build --target "$TARGET" --frozen --features helper
  cmp override.lock Cargo.lock
done
