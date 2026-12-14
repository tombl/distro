# Cross-compiling for Lowland

On Linux, enter the SDK from the repository root.

```sh
nix develop .#sdk
```

Keep that shell open and use your project's usual build command. The programs
run inside Lowland. Host tools such as Cargo build scripts still run on the
machine doing the build.

## Run and test

Use `cargo run`, `cargo test`, `go run`, `go test`, `zig build run` or
`zig build test` as usual. The shell also configures CTest and Meson's test
runner for the guest. To run a single executable, use `lowland-exec ./hello`.

Each invocation starts a fresh Linux guest with an empty working directory
at `/tmp`. It gets a read-only copy of the executable under `/program`,
its arguments and standard streams. It has no network or host project mount.
Host build scripts and generators still run with your normal host access.

Tests that load data relative to the project need to embed it at build time
or use [the CLI](../../packages/lowland/README.md) to mount specific files.
For example, to give a test access to `./fixtures`, stage the executable in
`build` and mount both directories read-only.

```sh
npx lowland run -v ./build:/program:ro -v ./fixtures:/tmp/fixtures:ro -w /tmp /program/hello
```

## C and C++

```sh
mkdir -p build
clang distro/sdk/tests/hello.c -o build/hello-c
clang++ distro/sdk/tests/hello.cc -o build/hello-cxx
```

Both drivers target `wasm32-unknown-linux-musl`. Use `clang++` for the final link
when a program contains C++. It links libc++ and libc++abi, including the
unwinder for C++ exceptions.

With Node and the [Lowland CLI](../../packages/lowland/README.md) installed,
mount the build directory read-only and run the program directly. It catches
`std::out_of_range` and prints `hello from C++`.

```sh
npx lowland run -v ./build:/work:ro /work/hello-cxx
```

After editing the source, recompile and repeat the same command. To ship a
standalone image, put the executable in the guest filesystem.

```sh
npx lowland build -f ./build/hello-cxx:/bin/hello -o hello.erofs
npx lowland run --image hello.erofs hello
```

The [porting guide](https://docs.low.land/your-own-software/) shows how to
use the same image in Node and a browser.

For an existing project, start with a clean build directory.

- Makefiles can use `$CC`, `$CXX`, `$AR` and `$RANLIB`. For a code generator
  that must run during the build, use `$CC_FOR_BUILD` or `$CXX_FOR_BUILD`.
- For Autoconf projects, run `./configure && make`. The shell sets `CONFIG_SITE`
  to select the guest target and supply cross-compilation answers.
- For CMake, start with a fresh build directory so CMake reads the shell's
  `CMAKE_TOOLCHAIN_FILE`. Run `cmake -S . -B build-wasm -G Ninja`, then
  `cmake --build build-wasm`.
- For Meson, run `meson setup build-wasm --cross-file wasm32-unknown-linux-musl`,
  then `meson compile -C build-wasm`.

## Rust

```sh
cargo new --bin hello-rust
cd hello-rust
cargo build
```

Cargo targets `wasm32-lowland-linux-musl`. Look for the program at
`target/wasm32-lowland-linux-musl/debug/hello-rust`. Use `cargo build --release`
to produce the optimized program under `release/`. In an existing workspace,
run the same build command from your crate directory.

Cargo sets `TARGET=wasm32-lowland-linux-musl` for build scripts. When building
C code, use the SDK compiler as configured. Its target is
`wasm32-unknown-linux-musl`.

## Go

In a Go module, run `go build`. For a single file, use the following example
from the repository root.

```sh
go build -o hello-go distro/sdk/tests/hello.go
CGO_ENABLED=1 go build -o hello-cgo distro/sdk/tests/hello-cgo.go
```

The SDK selects `GOOS=linux` and `GOARCH=wasm` and trims build paths so
programs can be packaged in an APK. Enable cgo for projects that link static
C code. The shell supplies the guest compiler through `CC`.

## Zig

```sh
mkdir greeting
cd greeting
zig init
zig build
zig build test
zig build run
```

The shell sets `ZIG_BUILD_TARGET=wasm32-linux-musl` as the default for
`b.standardTargetOptions(.{})`. Explicit project targets and `-Dtarget`
take precedence. A build-time generator can use `b.graph.host`, and
`zig build -Dtarget=native` builds the whole project for the host.

Keep using `build.zig.zon` for packages. Zig checks their content hashes.
The [mixed project](tests/zig/build.zig) uses a Zig dependency, a native
generator and C and C++ sources. The Wasm executable links musl and the
SDK's libc++.

For an APK, use `zig build -Doptimize=ReleaseSafe` and strip debug sections
from the copy you package. Keep the original for debugging.

```sh
cp zig-out/bin/greeting.wasm greeting
"$STRIP" --strip-debug greeting
```

For a Debug APK that includes C or C++, set `.sanitize_c = .trap` on the
module in `build.zig` before building. The checks still run, but violations
trap without the detailed sanitizer messages. Those messages can contain
Nix store paths even after stripping. Leave the default diagnostics enabled
when running directly from `zig-out`.

## Dependency sources

Start with the versions your project already uses. The SDK includes prepared
sources for dependencies that need changes for Linux on Wasm. Cargo and Go
resolve your dependencies first, then look up the selected version and
upstream checksum. Neither tool runs a patch script in your project.

In an existing Cargo workspace, keep your lockfile and inspect the paths
Cargo selected.

```sh
cargo build --locked
cargo tree --locked
```

If both a host build script and a guest library use the same crate, they
share one source tree. Target conditions select the guest code. Cargo
respects a target set in `.cargo/config.toml`, `CARGO_BUILD_TARGET` or
`--target`. An explicit host build, for example `cargo build --target host-tuple`,
uses the original sources. Local paths, `[patch]` and `[replace]` take precedence.

In a Rust port, use this condition for code that requires the 32-bit Linux
ABI. WALI also has `target_arch = "wasm32"`, but uses a 64-bit C `long`.

```rust
#[cfg(all(
    target_arch = "wasm32",
    target_os = "linux",
    target_env = "musl",
    target_vendor = "lowland",
))]
const _: () = assert!(size_of::<std::ffi::c_long>() == 4);
```

For a Go module, check the directory and upstream checksum of each dependency.

```sh
go build -mod=readonly .
go list -deps -f '{{if .Module}}{{.ImportPath}} {{.Dir}} {{.Module.Sum}}{{end}}' .
```

Go keeps the original downloads in its module cache. The binary's
`runtime/debug.ReadBuildInfo` includes the prepared hashes in the
`wasmports` setting. Workspace modules, directory replacements and vendored
sources stay under your control.

If the SDK reports that a required port is missing, check which version the
project selected. For example, use `cargo tree -i libc` or
`go list -m golang.org/x/sys`. You can supply your own source with
`[patch.crates-io]` or a local Go `replace` directive. Review the resulting
dependency changes as you would for any change to your project.

## Hosts

On macOS, use a [Linux builder](../../contributing.md#prerequisites) for Nix
builds. For an interactive SDK shell, run `nix develop .#sdk` inside Linux.
