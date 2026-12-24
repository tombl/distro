# Your own software

[Recipes](README.md) · [`lowland/image/build`](../reference/image-build.md) · [Limits](../limits.md#programs)

## Install a package at runtime

This needs [a network](networking.md) and
[a writable root](start.md#make-the-whole-root-writable). `lowland run` has a
writable root already.

```js
await guest.run(["apk", "add", "jq"]);
```

```sh
npx lowland run --network nat sh -c 'apk add jq && echo "{}" | jq .'
```

It is gone when the machine ends. For anything you boot often, build an image.

## Build an image

```sh
npx lowland image -p busybox -p python3 -f ./job.sh:/usr/bin/job:0755 -o app.erofs
npx lowland run --image app.erofs job
```

Or from Node.js:

```js
import { buildImage } from "lowland/image/build";

await buildImage({
  packages: ["busybox", "python3"],
  files: { "/usr/bin/job": { source: "./job.sh", mode: "0755" } },
  output: "app.erofs",
});
```

The image holds only what you list, so include `busybox` if anything needs a
shell. For a disk the guest can write to, add `--format ext4 --size 64M`.

## Boot your image

In [Get started](start.md), replace the disk. In Node.js:

```js
import { fileStorage } from "lowland/node";

const disk = blockDevice(await fileStorage("app.erofs"), { serial: "system" });
```

In a browser, [download it](files.md#boot-a-downloaded-disk).

## Compile a program

This needs only npm. It compiles in a machine with Clang, which it downloads
once. Put your source in `src/hello.c`, and save this as `hello.mts`:

```ts
import { host } from "lowland/build";
import * as pkgs from "lowland/pkgs";

export default pkgs.lib.pkg(() => ({
  name: "hello",
  version: "1",
  src: host(new URL("./src/", import.meta.url)),
  build: `cc -O2 hello.c -o hello && install -Dm755 hello "$out/usr/bin/hello"`,
}));
```

```sh
npx lowland build ./hello.mts -o hello
npx lowland image -f ./hello/usr/bin/hello:/bin/hello -o hello.erofs
npx lowland run --image hello.erofs hello
```

[Package recipes](packages.md) covers dependencies, downloads and Rust.

## Compile with the SDK

The SDK compiles C, C++, Rust and Go for the guest on your own computer. It needs
[Nix](https://nixos.org/download) with flakes, on Linux or with a
[Linux builder](https://nixos.org/manual/nixpkgs/unstable/#sec-darwin-builder)
on macOS.

```sh
nix develop github:tombl/distro#sdk
```

### C and C++

```sh
clang hello.c -o hello
npx lowland image -f ./hello:/bin/hello -o hello.erofs
npx lowland run --image hello.erofs hello
```

### Autotools

```sh
./configure --prefix=/usr/local && make && make install DESTDIR=$PWD/stage
npx lowland image -f ./stage/usr/local/bin/hello:/usr/local/bin/hello:0755 -o hello.erofs
```

CMake is configured too. Meson takes `--cross-file wasm32-unknown-linux-musl`.

### Rust

```sh
cargo build --release
npx lowland image -f ./target/wasm32-lowland-linux-musl/release/hello:/bin/hello -o hello.erofs
```

Select guest code with `cfg(all(target_os = "linux", target_vendor = "lowland"))`.

### Go

```sh
go build -o hello .
npx lowland image -f ./hello:/bin/hello -o hello.erofs
```

With C code, use `CGO_ENABLED=1 go build`.

### When a dependency is missing a port

The SDK swaps in a prepared source for crates and Go modules that need one, and
leaves your lockfile alone. If it reports a missing port, find the version with
`cargo tree -i libc` or `go list -m golang.org/x/sys`, then supply your own with
`[patch.crates-io]` or a Go `replace`.

## Start a project from the template

The template builds a C program into an image and runs it in Node.js and a web
page.

```sh
mkdir hello && cd hello
nix flake init -t github:tombl/distro#port
nix build .#image -o public/hello.erofs
npm install
npm run boot
npm run dev
```

To port something else, point `src` in `package.nix` at its source and list its
libraries in `buildInputs`. Add packages to the image in `flake.nix`:

```nix
image = wasmpkgs.mkImage {
  name = "hello";
  packages = [ wasmpkgs.busybox wasmpkgs.xz hello ];
  files."/etc/motd" = ./motd;
};
```

## Share a package

In the template, this writes an APK that others can put in their own images:

```sh
nix build .#apk
npx lowland image -p ./result/hello-1.0-r0.apk -o hello.erofs
```

Local packages are not signed, so install only ones you trust. Declare what a
package needs at runtime with `passthru.apk.depends = [ "ca-certificates" ];`.
