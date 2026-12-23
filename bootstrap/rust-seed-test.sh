#!/bin/busybox sh
# Builds Rust programs from the build seed (/dev/vdb) and the Rust seed
# (/dev/vdc), stacked as a recipe would, with nothing else in the root.

fail() {
  printf 'vm test guest failure: %s\n' "$*"
  exit 1
}

if [ "$1" != inside ]; then
  mount -t devtmpfs devtmpfs /dev || fail "mounting devtmpfs failed"
  mkdir -p /c /rust /new
  mount -t erofs -o ro /dev/vdb /c || fail "mounting the build seed failed"
  mount -t erofs -o ro /dev/vdc /rust || fail "mounting the Rust seed failed"
  mount -t tmpfs tmpfs /run || fail "mounting a tmpfs failed"
  mkdir /run/upper /run/work
  mount -t overlay overlay -o lowerdir=/rust:/c,upperdir=/run/upper,workdir=/run/work /new ||
    fail "stacking the seeds failed"
  mount -t devtmpfs devtmpfs /new/dev
  mount -t proc proc /new/proc
  cp "$0" /new/test.sh
  exec chroot /new /bin/busybox sh /test.sh inside
fi

export PATH=/usr/bin:/bin HOME=/tmp TMPDIR=/tmp
cd /tmp || fail "cd /tmp"

echo 'fn main() { println!("hello from guest rustc"); }' >hello.rs
rustc -O hello.rs || fail "compiling hello.rs exited with $?"
[ "$(./hello)" = "hello from guest rustc" ] || fail "running hello"

echo 'fn main() { let x: u32 = "no"; missing(); }' >broken.rs
rustc broken.rs 2>errors
status=$?
[ "$status" = 1 ] || fail "a program with errors exited with $status, not 1"
grep -q 'aborting due to 2 previous errors' errors || fail "errors: $(cat errors)"
echo 'fn main( {' | rustc - 2>errors
status=$?
[ "$status" = 1 ] || fail "a syntax error exited with $status, not 1"
grep -q 'aborting due to' errors || fail "errors: $(cat errors)"

cat >half.rs <<'EOF'
/// ```
/// assert_eq!(half::half(4), 2);
/// ```
pub fn half(n: u32) -> u32 { assert!(n % 2 == 0, "odd"); n / 2 }
#[test]
#[should_panic = "odd"]
fn odd() { half(3); }
EOF
rustc --edition=2024 --crate-type=lib half.rs || fail "compiling half.rs exited with $?"
rustdoc --edition=2024 --test half.rs --extern half=libhalf.rlib >output 2>&1 ||
  fail "rustdoc --test exited with $?: $(cat output)"
grep -q 'test result: ok. 1 passed' output || fail "rustdoc --test: $(cat output)"
rustc --edition=2024 --test -Zpanic-abort-tests half.rs -o half || fail "compiling the test"
./half >output 2>&1 || fail "the test exited with $?: $(cat output)"
grep -q 'odd - should panic ... ok' output || fail "the test printed: $(cat output)"

# A program, a derive macro it uses twice and once more through a library,
# and a build script. The macro counts its expansions in a static.
mkdir -p use/src shape/src shape-derive/src
cat >Cargo.toml <<'EOF'
[workspace]
members = ["use", "shape", "shape-derive"]
resolver = "3"
EOF
cat >shape-derive/Cargo.toml <<'EOF'
[package]
name = "shape-derive"
version = "0.1.0"
edition = "2024"
[lib]
proc-macro = true
EOF
cat >shape-derive/src/lib.rs <<'EOF'
use proc_macro::{TokenStream, TokenTree};
use std::sync::atomic::{AtomicU32, Ordering};

static EXPANSIONS: AtomicU32 = AtomicU32::new(0);

#[proc_macro_derive(Shape)]
pub fn shape(input: TokenStream) -> TokenStream {
    let count = EXPANSIONS.fetch_add(1, Ordering::Relaxed);
    let mut tokens = input.into_iter().skip_while(|token| token.to_string() != "struct");
    let Some(TokenTree::Ident(name)) = tokens.nth(1) else { panic!("only structs have a shape") };
    format!("impl shape::Shape for {name} {{ const SHAPE: (&str, u32) = (\"{name}\", {count}); }}")
        .parse()
        .unwrap()
}
EOF
cat >shape/Cargo.toml <<'EOF'
[package]
name = "shape"
version = "0.1.0"
edition = "2024"
[dependencies]
shape-derive = { path = "../shape-derive" }
EOF
cat >shape/src/lib.rs <<'EOF'
pub use shape_derive::Shape;
pub trait Shape {
    const SHAPE: (&str, u32);
}
EOF
cat >use/Cargo.toml <<'EOF'
[package]
name = "use"
version = "0.1.0"
edition = "2024"
[dependencies]
shape = { path = "../shape" }
EOF
cat >use/build.rs <<'EOF'
fn main() {
    println!("cargo::rustc-env=BUILT_FOR={}", std::env::var("TARGET").unwrap());
}
EOF
cat >use/src/main.rs <<'EOF'
use shape::Shape;
#[derive(Shape)]
struct Circle;
#[derive(Shape)]
struct Square;
fn main() {
    println!("{:?} {:?} {}", Circle::SHAPE, Square::SHAPE, env!("BUILT_FOR"));
}
EOF
cargo build --offline --release || fail "cargo build exited with $?"
found=$(target/release/use)
[ "$found" = '("Circle", 0) ("Square", 1) wasm32-unknown-linux-musl' ] || fail "use printed $found"

# A macro that panics is an ordinary error, and so is cargo's exit.
sed -i 's/struct Square/enum Square { Side } struct _Rest/' use/src/main.rs
cargo build --offline --release 2>errors
status=$?
[ "$status" = 101 ] || fail "a failing cargo build exited with $status, not 101"
grep -q 'help: message: only structs have a shape' errors || fail "errors: $(cat errors)"
