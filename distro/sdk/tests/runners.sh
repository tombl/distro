# shellcheck shell=bash
set -euo pipefail
: "${out:?}"
export HOME=$TMPDIR/home CARGO_HOME=$TMPDIR/cargo CARGO_NET_OFFLINE=true
export GOCACHE=$TMPDIR/go GOMODCACHE=$TMPDIR/modules GOPROXY=off
export ZIG_GLOBAL_CACHE_DIR=$TMPDIR/zig-cache
mkdir -p "$HOME" hello-go hello-zig

# Host-side build scripts may use the project. Target executables receive
# only themselves, standard streams and arguments.
cargo new --bin --vcs none hello-rust
(
  cd hello-rust
  touch host-only
  cat >src/main.rs <<'RS'
fn main() {
    println!("{}", std::env::args().nth(1).unwrap());
}
#[test]
fn guest() {
    assert_eq!(std::env::consts::ARCH, "wasm32");
    assert_eq!(std::env::current_dir().unwrap().to_str(), Some("/tmp"));
    assert!(!std::path::Path::new("host-only").exists());
    assert_eq!(std::fs::read_dir("/program").unwrap().count(), 1);
    assert!(std::fs::write("/program/file", b"no").is_err());
    std::fs::write("guest-only", b"temporary").unwrap();
}
RS
  cargo generate-lockfile
  cp Cargo.lock original.lock
  cargo run --locked -- 'two words' | grep -Fx 'two words'
  cargo test --locked
  cmp original.lock Cargo.lock
  test ! -e guest-only
)
(
  cd hello-go
  go mod init example.org/hello
  cat >main.go <<'GO'
package main
import ("fmt"; "os"; "runtime")
func main() { fmt.Println(runtime.GOOS, runtime.GOARCH, os.Args[1]) }
GO
  cat >main_test.go <<'GO'
package main
import ("os"; "testing")
func TestGuest(t *testing.T) {
    if _, err := os.Stat("/proc/self"); err != nil { t.Fatal(err) }
    if _, err := os.Stat("go.mod"); !os.IsNotExist(err) { t.Fatal("unexpected host module") }
}
GO
  go run . 'two words' | grep -Fx 'linux wasm two words'
  go test ./...
)
(
  cd hello-zig
  zig init
  zig build run -j"$NIX_BUILD_CORES" -- 'two words'
  zig build test -j"$NIX_BUILD_CORES" --summary all
)

cat >test.c <<'C'
#include <stdio.h>
#include <string.h>
#include <unistd.h>
int main(int argc, char **argv) {
    if (argc != 2 || strcmp(argv[1], "two words") || access("/proc/self", F_OK)) return 1;
    puts("hello from Linux");
    return 0;
}
C
cat >CMakeLists.txt <<'CMAKE'
cmake_minimum_required(VERSION 3.23)
project(example LANGUAGES C)
enable_testing()
add_executable(hello test.c)
add_test(NAME guest COMMAND hello "two words")
CMAKE
cmake -S . -B out -G Ninja
cmake --build out
ctest --test-dir out --no-tests=error -V | tee ctest.log
grep -F 'hello from Linux' ctest.log

cat >meson.build <<'MESON'
project('hello', 'c')
exe = executable('hello', 'test.c')
test('guest', exe, args: ['two words'])
MESON
meson setup compiled --cross-file wasm32-unknown-linux-musl
meson test -v -C compiled
grep -F 'hello from Linux' compiled/meson-logs/testlog.txt

# Exercise piped stdin, option-like arguments and a non-zero guest exit.
cat >exit.c <<'C'
#include <stdio.h>
#include <string.h>
int main(int argc, char **argv) {
    return argc == 2 && !strcmp(argv[1], "--help") && getchar() == 'X' ? 42 : 1;
}
C
clang exit.c -o "exit code"
status=0
printf X | lowland-exec "./exit code" --help || status=$?
test "$status" -eq 42
touch "$out"
