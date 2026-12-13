# Cross-compiling for Lowland

On Linux, enter the SDK from the repository root.

```sh
nix develop .#sdk
```

Keep that shell open and use your project's usual build command. The programs
run inside Lowland. Host tools such as Cargo build scripts still run on the
machine doing the build.

## C and C++

```sh
mkdir -p build
clang distro/sdk/tests/hello.c -o build/hello-c
clang++ distro/sdk/tests/hello.cc -o build/hello-cxx
```

Both drivers target `wasm32-unknown-linux-musl`. Use `clang++` for the final link
when a program contains C++. It links libc++ and libc++abi, including the
unwinder for C++ exceptions.

The C++ program catches a `std::out_of_range` exception and prints `hello from C++`.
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

Cargo targets `wasm32-unknown-linux-musl`. The program is
`target/wasm32-unknown-linux-musl/debug/hello-rust`. Use `cargo build --release`
to produce the optimized program under `release/`. In an existing workspace,
run the same build command from your crate directory.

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

## Hosts

On macOS, use a [Linux builder](../../contributing.md#prerequisites) for Nix
builds. For an interactive SDK shell, run `nix develop .#sdk` inside Linux.
