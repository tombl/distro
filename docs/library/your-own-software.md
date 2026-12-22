# Your own software

[Library](README.md) · [Manual](../README.md)

Guest programs are WebAssembly binaries for 32-bit Linux, linked statically against musl. Your
existing x86 or Arm binaries do not run, and neither do container images. Software has to be
compiled for the guest, and either installed at runtime or built into the root image.

The default image has BusyBox and apk, and the public repository has a few dozen ported
packages, Python, Lua, QuickJS, Git, curl, SQLite and Vim among them. If what you need is
there, you need no compiler.

## Installing at runtime

Use a [writable root](files-and-storage.md#the-root-filesystem) and a network to install packages with `apk add`.

```js
await guest.run(["apk", "add", "python"]);
```

```sh
npx lowland run --network nat sh -c 'apk add python && python3 -V'
```

The package lands in the memory layer, so it costs a download on every boot and is gone when the
machine ends. That is fine for trying things. For anything you boot repeatedly, build an
image.

## Building an image

`buildImage()` runs in Node.js and needs nothing else. It boots a machine, installs packages
into a fresh filesystem there, copies in host files, and writes the image:

`build.mjs`

```js
import { buildImage } from "lowland/image/build";

await buildImage({
  packages: ["busybox", "python"],
  files: { "/usr/bin/run-tests": { source: "./run-tests.sh", mode: "0755" } },
  output: "runner.erofs",
});
```

The same build from a shell:

```sh
npx lowland image -p busybox -p python -f ./run-tests.sh:/usr/bin/run-tests:0755 -o runner.erofs
```

The image contains only what you list, so include `busybox` if anything needs a shell. Packages
named like `jq` come from the public repository, with dependencies and signature checks. Paths
to local `.apk` files are installed without a signature check, and a build that uses only local
files needs no network. The [Images reference](images.md) lists every option.

Run a command with the finished image.

```sh
npx lowland run --image runner.erofs run-tests
```

In the [quick start](README.md), replace the disk with a local file in Node.

```js
import { fileStorage } from "lowland/node";

const disk = blockDevice(await fileStorage("runner.erofs"));
```

The service can now call `guest.run(["python3", "-c", code])`. For a web
application, see [loading an image in a browser](hosting.md#downloads).

### EROFS or ext4

EROFS, the default, is read-only and compressed. For a writable disk use
`--format ext4 --size 64M`, writable storage and a mount with `type: "ext4"`.
Use `-v data.ext4:/` on the command line. Attach a writable image to one
machine at a time and call `await guest.shutdown()` before disposal.

### An init program

After entering the root, start a service with `guest.spawn(["/usr/bin/my-service"])`.
Wait for its `status` promise and call `guest.shutdown()` if the machine should
end with that service. The agent stays PID 1. To supply your own PID 1,
[boot without the agent](layers.md#machines-without-the-guest-agent).

## Compiling your own

The SDK cross-compiles C, C++, Rust and Go for the guest. It is a Nix package set, so you need
[Nix](https://nixos.org/download) with flakes. On macOS, guest programs build on a Linux
builder such as the
[nixpkgs Linux builder](https://nixos.org/manual/nixpkgs/unstable/#sec-darwin-builder).

### With the porting template

Start with a C program that asks the running kernel for its name and architecture. Build
it once and run it in two places.

```sh
mkdir hello && cd hello
nix flake init -t github:tombl/distro#port
nix build .#image -o public/hello.erofs
npm install
npm run boot
npm run dev
```

`npm run boot` prints `Hello from Linux on wasm!` in Node. Open the local URL printed by
`npm run dev` to see the same greeting in a browser. Edit the message in `hello.c`, repeat
the `nix build` command and reload the page. The browser runs the new binary locally.

Both entry points call this function.

`hello.mjs`

```js
import { blockDevice, bootMachine, guestAgent, MountFlags } from "lowland";

export async function hello(image) {
  const agent = guestAgent();
  const disk = blockDevice(image, { serial: "system" });
  const machine = await bootMachine({ cpus: 1, devices: [agent, disk] });
  try {
    const guest = await agent.init(machine);
    await guest.fs.mkdir("/system");
    await guest.mount("/dev/disk/by-id/virtio-system", "/system", { type: "erofs", flags: MountFlags.RDONLY });
    await guest.enterRoot("/system");
    return await guest.run(["hello"]);
  } finally {
    await machine[Symbol.asyncDispose]();
  }
}
```

Node passes storage opened with `fileStorage`. The page passes
`blobStorage` over the response from fetching `hello.erofs`, a URL
relative to the page. Vite serves the files under `public/` and sets the
[isolation headers](hosting.md#the-headers) in development and preview. For deployment,
run `npm run build` and serve `dist/` with the same headers.

The program also runs without either entry point.

```sh
npx lowland run --image public/hello.erofs hello
```

`package.nix` is an ordinary `stdenv.mkDerivation` whose `stdenv` cross-compiles for the guest.
The prefix is `/` and `DESTDIR` is the output, so `make install` puts the program at
`bin/hello` and the image at `/bin/hello`. Autotools, CMake and Meson projects follow the same
convention. To port something else, point `src` at its source and add dependencies from the
package set to `buildInputs`.

`mkImage` takes the same `files`, `links` and `format` as `buildImage()` and installs Nix
packages. To include `jq` alongside your program, change the image in `flake.nix`.

```nix
image = wasmpkgs.mkImage {
  name = "hello";
  packages = [ wasmpkgs.busybox wasmpkgs.jq hello ];
  files."/etc/motd" = ./motd;
};
```

### Share a package

To let another application choose what goes into its image, give it the APK. The template
defines `apk = wasmpkgs.mkApk hello;` in `flake.nix`. This uses the same packaging step as
`mkImage`. Build just the archive with Nix.

```sh
nix build .#apk
```

The output directory contains `hello-1.0-r0.apk`. An embedder with the file and the
`lowland` npm package can build and run an image offline.

```sh
npx lowland image -p ./result/hello-1.0-r0.apk -o standalone.erofs
npx lowland run --image standalone.erofs hello
```

This works without a shell because `hello` is a static executable. If a program needs other
packages, include them in the image too. Local APKs are unsigned, so only install archives
you trust.

By default `mkApk` takes the package name and version from the derivation. You can declare
runtime dependencies in `passthru.apk.depends` and refer to the exact archive path from
Nix with `"${apk}/${apk.filename}"`.

### Try a program without packaging it

In the template directory, enter the SDK shell on Linux. All four compilers are in
the same shell. They build for the guest by default.

```sh
nix develop github:tombl/distro#sdk
```

Pick one of these examples. Each one puts a single executable at `/bin/hello` in the
image the template loads. The program can run without a shell or an APK database.

#### C and C++

```sh
clang hello.c -o hello
npx lowland image -f ./hello:/bin/hello -o public/hello.erofs
```

Use `clang++` for a C++ program, including the final link. Both drivers target
`wasm32-unknown-linux-musl`.

#### Rust

```sh
cargo new --bin hello-rust
cd hello-rust
cargo build --release
cd ..
npx lowland image -f ./hello-rust/target/wasm32-lowland-linux-musl/release/hello-rust:/bin/hello -o public/hello.erofs
```

The SDK's Rust target is `wasm32-lowland-linux-musl`. The vendor distinguishes
Lowland from WALI, which also reports `wasm32`, `linux` and `musl` but uses a
64-bit C `long`. Lowland uses a 32-bit C `long`. To isolate a change to this target,
use a condition like this one.

```rust
#[cfg(all(
    target_arch = "wasm32",
    target_os = "linux",
    target_env = "musl",
    target_vendor = "lowland",
))]
const _: () = assert!(size_of::<std::ffi::c_long>() == 4);
```

#### Go

```sh
cat > hello.go <<'EOF'
package main

import "fmt"

func main() { fmt.Println("Hello from Go!") }
EOF
go build -o hello-go hello.go
npx lowland image -f ./hello-go:/bin/hello -o public/hello.erofs
```

The shell sets `GOOS=linux` and `GOARCH=wasm`. For a project that calls C code,
use `CGO_ENABLED=1 go build`. The SDK supplies the guest C compiler.

#### Run the result

```sh
npm run boot
npm run dev
```

The greeting in Node and on the page comes from the program you just compiled.
After an edit, repeat the compiler and image commands and reload the page.

### Working with dependencies

Start with the versions your project already uses. Cargo and Go resolve dependencies
as usual. For libraries that need a port, the SDK looks up a prepared source tree by
version and upstream checksum. You can see which sources the build uses.

```sh
# In a Cargo project with a lockfile
cargo build --locked
cargo tree --locked

# In a Go module
go build -mod=readonly .
go list -deps -f '{{if .Module}}{{.ImportPath}} {{.Dir}}{{end}}' .
```

When a host build script and a guest library share a crate, Cargo builds each from
the same source tree. Target conditions select the guest code. An explicit host build
such as `cargo build --target host-tuple` uses the original sources.

If the SDK reports a missing port, look up the selected version with
`cargo tree -i libc` or `go list -m golang.org/x/sys`, for example. You can provide
your own port with a Cargo `[patch.crates-io]` entry or a local Go `replace` directive.
The SDK leaves workspace sources, local dependencies and Go vendor directories alone.

### Cross-compiling an existing C project

`CC`, `CXX`, `AR` and the rest name the guest toolchain. The shell configures Autoconf and
CMake. Meson takes `--cross-file wasm32-unknown-linux-musl`. For an Autotools project
that installs a program called `hello`, stage the files and put them in an image with
`lowland image`.

```sh
./configure --prefix=/usr/local && make && make install DESTDIR=$PWD/stage
npx lowland image -f ./stage/usr/local/bin/hello:/usr/local/bin/hello:0755 -o hello.erofs
npx lowland run --image hello.erofs hello
```

The guest agent searches `/usr/local/sbin` and `/usr/local/bin` first, so you can run the
installed program by name. See [Run a program](running-programs.md#run-a-program) for the full
search path.

Most programs build unchanged. The ones that don't usually fork, map memory, or spin.
[What runs, and what doesn't](what-runs.md) covers each case and what to change.

[Next · What runs, and what doesn't](what-runs.md)
