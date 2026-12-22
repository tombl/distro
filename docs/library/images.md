# Images

[Library](README.md) · [Manual](../README.md)

A guest's root filesystem comes from an image attached to the machine as a block device. This
page describes what an image must contain, and the three ways to get one:

- `rootImage()` from `lowland/image` returns read-only storage for the bundled system.
- `buildImage()` from `lowland/image/build` builds an image file in Node.js. It is also
  available as the `lowland image` command.
- `mkImage` is a Nix function that builds an image file from Nix packages.

## Which to use

Start with `lowland run --network nat` to try packages. In a running guest with a network attached,
`apk add` installs packages from the public repository. Those packages are lost when the
machine ends.

Use `buildImage()` when the image should already contain packages from the public repository,
or programs and files from the host. It needs only Node.js.

Use `mkImage` when you build programs from source with Nix, as described in
[Your own software](your-own-software.md#compiling-your-own). It installs Nix packages, not packages from the public
repository.

`buildImage()` and `mkImage` both write an image file. Boot it with
`lowland run --image app.erofs`, as shown in
[Your own software](your-own-software.md#building-an-image).

## The image contract

Use a filesystem that the guest kernel supports. EROFS is a compressed,
read-only choice for distribution. An ext4 disk can retain writes. Include
the program, its dependencies and the directories `/dev`, `/sys` and
`/proc` for the root switch. The guest agent comes in its own initramfs.
Include BusyBox only if you want its tools.

## `rootImage()`

```js
import { blockDevice } from "lowland/machine";
import { rootImage } from "lowland/image";

const disk = blockDevice(await rootImage());
```

Attach the disk as shown in the [quick start](README.md).

### The bundled image

The bundled EROFS image contains the following files.

- BusyBox, which provides `/bin/sh` and the standard commands.
- apk-tools, configured to install signed packages from the public repository,
  `http://assets.low.land/apk/wasm32/Packages.adb`.
- CA certificates.
- An `/etc/resolv.conf` that links to `/proc/net/pnp`, where the kernel lists the nameserver of
  the machine's network. A machine without a network has no nameserver.

To install packages, attach a [network](networking.md) and use a
[writable root](files-and-storage.md#the-root-filesystem).

```js
await guest.run(["apk", "add", "jq"]);
```

### Sources

Choose the storage when attaching your own image. Each of these can
be passed to `blockDevice`.

| Storage | Where it reads |
| --- | --- |
| `fileStorage(path)` from `lowland/node` | Node file, a block at a time |
| `opfsStorage(handle)` from `lowland/browser` | A browser sync access handle |
| `blobStorage(blob)` from `lowland/machine` | A Blob, such as a fetched image |
| `memoryStorage(bytes)` from `lowland/machine` | A byte array |

With a custom reader, implement `BlockStorage`. Its capacity must be a whole
number of 512-byte sectors. Pass `{ writable: true }` to file, OPFS or memory
storage to persist writes in the underlying medium.

## `buildImage()`

```js
import { buildImage } from "lowland/image/build";

await buildImage({
  packages: ["busybox", "jq"],
  files: { "/usr/bin/hello": { source: "./hello.sh", mode: "0755" } },
  output: "app.erofs",
});
```

`buildImage()` boots a machine from a builder image inside the `lowland` package, builds
the image in it, and writes it to `output`. It runs only in Node.js. Its options are:

| Option     | Default          | Description                                                                                                                                                                                    |
| ---------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages` | `[]`             | Packages to install. A name such as `"jq"` is installed from the public repository, with its dependencies and a signature check. A value that ends in `.apk` or contains `/` is a local file, installed without a signature check.                                   |
| `files`    | `{}`             | Host files to copy, keyed by absolute guest path. A value is a host path, or `{ source, mode }` with an octal mode string such as `"0755"`. Without a mode, a file keeps its host mode. A directory is copied whole, and its guest path must not already exist in the image. |
| `links`    | `{}`             | Symbolic links to create, keyed by absolute guest path, with the link target as the value.                                                                                                    |
| `format`   | `"erofs"`        | `"erofs"` or `"ext4"`.                                                                                                                                                                         |
| `compression` | `"deflate"`   | How an EROFS image is compressed: `"deflate"`, `"lzma"`, or `"none"`. `"deflate"` typically makes an image 2 to 3 times smaller at a small cost on reads. `"lzma"` is about 14% smaller again but reads about half as fast. An ext4 image is never compressed. |
| `label`    | none             | The filesystem label, 1 to 15 letters, digits, dots, underscores, or hyphens.                                                                                                                  |
| `size`     | `"256M"`         | The image size, in bytes or with a `K`, `M`, or `G` suffix. An EROFS image is only as large as its contents, so for EROFS this is the largest size allowed.                                    |
| `output`   | required         | The path to write the image to.                                                                                                                                                                |

Supply at least one package, file or link. A standalone executable can go straight into
the image, without a package database or a shell.

```js
await buildImage({ files: { "/bin/hello": "./hello" }, output: "hello.erofs" });
```

The machine that runs the build uses the host's network only when a package is given by name.
Files and links are applied after the packages are installed. Like `mkImage`, `buildImage()`
creates the directories that the image contract requires.

### `lowland image`

```sh
npx lowland image -p busybox -p jq -f ./hello.sh:/usr/bin/hello:0755 -o app.erofs
```

The `lowland image` command comes from the `lowland` package. It takes the same options as
`buildImage()`:

| Flag                           | Option                                                           |
| ------------------------------ | ---------------------------------------------------------------- |
| `-p`, `--package <name\|path>` | Adds an entry to `packages`. Repeat it for each package.         |
| `-f`, `--file <host:guest[:mode]>` | Adds an entry to `files`. Repeat it for each file.           |
| `-l`, `--link <guest=target>`  | Adds an entry to `links`. Repeat it for each link.               |
| `--format <format>`            | Sets `format`.                                                   |
| `--compression <compression>`  | Sets `compression`.                                              |
| `--label <label>`              | Sets `label`.                                                    |
| `--size <size>`                | Sets `size`.                                                     |
| `-o`, `--output <file>`        | Sets `output`.                                                   |

## `mkImage`

```nix
wasmpkgs.mkImage {
  name = "hello";
  packages = [
    wasmpkgs.busybox
    hello
  ];
}
```

`mkImage` is a function in the Nix package set of `github:tombl/distro`, which the porting
template calls `wasmpkgs`. Its result is the image file, named `${name}.${format}`. Like
`buildImage()`, it needs at least one package, file or link. An image built solely from
files and links needs no APK repository.

| Argument   | Default          | Description                                                                                                                                                                                  |
| ---------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`     | required         | The name of the result.                                                                                                                                                                      |
| `packages` | `[ ]`            | Guest packages to install: packages from the package set, such as `wasmpkgs.busybox`, and packages you build with its `stdenv`.                                                             |
| `files`    | `{ }`            | Files to add, keyed by absolute guest path. A value is a path, or `{ source; mode; }` with an octal mode string such as `"0755"`. Without a mode, a file is `0755` if it is executable and `0644` otherwise. |
| `links`    | `{ }`            | Symbolic links to create, keyed by absolute guest path, with the link target as the value.                                                                                                   |
| `format`   | `"erofs"`        | `"erofs"` or `"ext4"`.                                                                                                                                                                       |
| `label`    | none             | The filesystem label, at most 15 characters.                                                                                                                                                 |
| `size`     | `"256M"`         | The size of an ext4 image. An EROFS image is always exactly as large as its contents.                                                                                                        |

A package declares the packages it needs at runtime with `passthru.apk.depends`, a list of
names from the package set:

```nix
stdenv.mkDerivation {
  pname = "hello";
  # ...
  passthru.apk.depends = [ "jq" ];
}
```

`mkImage` installs those dependencies too, so `packages` lists only what the image is for. A
name is looked up first in `packages` and then in the package set.

Files and links are added after the packages are installed. Every file in the image is owned by
root.
