# Cross-compiling C and C++ for Lowland

From the repository root on Linux, enter the SDK shell and build the examples.

```sh
nix develop .#sdk
mkdir -p build
clang distro/sdk/tests/hello.c -o build/hello-c
clang++ distro/sdk/tests/hello.cc -o build/hello-cxx
```

Both drivers target `wasm32-unknown-linux-musl`. Use `clang++` for the final link
when a program contains C++. It links libc++ and libc++abi, including the
unwinder for C++ exceptions.

With Node and the [Lowland CLI](../../../packages/lowland/README.md) installed,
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

The [porting guide](https://github.com/tombl/distro/blob/main/docs/library/your-own-software.md) shows how to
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

On macOS, use a [Linux builder](../../contributing.md#prerequisites) for Nix
builds. For an interactive SDK shell, run `nix develop .#sdk` inside Linux.
