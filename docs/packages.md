# Package recipes

`lowland/build` runs build steps in Lowland machines and caches each result by
its inputs. A recipe is a function in an ordinary JavaScript or TypeScript
module.

## Build files and directories

Save this as `system.mts`, or `system.ts` if your `package.json` has
`"type": "module"`:

```ts
import { file, tree } from "lowland/build";

export const hello = file("#!/bin/sh\necho 'Hello from Lowland'\n", { mode: 0o755 });
export default tree({ "/usr/bin/hello": hello });
```

```sh
npx lowland build ./system.mts -o system
npx lowland build ./system.mts hello -o hello
```

The first writes the default export as a directory. The second writes one named
export as a file. `npx lowland build --help` lists the options. The module runs
on your computer, so only build ones you trust.

## Build a package from the collection

```sh
npx lowland build lowland/pkgs sqlite3 -o sqlite
```

## Write a package

Every package needs a `src`. `source.json` holds its `url`, `version` and
`integrity`, a hash such as `sha256-…` in base64.

```ts
import { host } from "lowland/build";
import * as pkgs from "lowland/pkgs";
import pin from "./source.json" with { type: "json" };

export default pkgs.lib.pkg(({ zlib = pkgs.zlib() }) => ({
  name: "example",
  version: pin.version,
  description: "Print an example",
  license: "MIT",
  src: pkgs.lib.source(pin, {
    patches: [host(new URL("./port.patch", import.meta.url))],
  }),
  buildDeps: [zlib],
  outputs: { dev: true },
  cache: pkgs.lib.ccache(),
  build: `
    make -j"$CORES"
    install -Dm755 example "$out/usr/bin/example"
    install -Dm644 example.h "$dev/usr/include/example.h"
  `,
}));
```

`buildDeps` are there during the build, and `runtimeDeps` come along with the
result. `cache` keeps compiled objects between builds. Someone else can replace
a dependency by calling the recipe with their own, as in `example({ zlib })`.

The build starts with Clang as `cc` and `c++`, musl, libc++, BusyBox and GNU
make. There is no `gcc`, and `$CC` is not set. Files from
`buildDeps` replace the standard ones, so a build that needs GNU sed gets it as
`sed`. `configure` already knows the machine and what this platform lacks, so
most packages need only `./configure --prefix=/usr`.

Everything goes in `/usr`. `/bin`, `/sbin` and `/usr/sbin` are links to
`/usr/bin`, and `/lib` is one to `/usr/lib`, from the `filesystem` package. A
build that installs a file under one of these links fails.

A program can use 256 MiB of memory unless its recipe sets `maxMemory`, in
bytes. The files a build writes, in `/tmp` and everywhere else, can take about
3.6 GiB together. Past that it fails with `No space left on device`.

| Expression | Contains |
| --- | --- |
| `pkg` | The package and its runtime dependencies |
| `pkg.output` | The package alone |
| `pkg.dev` | Its development files and what they need |

## Find out why a build fails

The error ends with the last output of the step that failed. `--verbose` also
shows each step's command.

## Boot a machine from a tree

```ts
import { build, file, tree, union } from "lowland/build";
import { blockDevice } from "lowland/devices";
import { guestAgent, MountFlags } from "lowland/guest";
import { bootMachine } from "lowland/machine";
import { diskStore } from "lowland/node";
import * as pkgs from "lowland/pkgs";

const mounts = ["dev", "proc", "sys"];
const root = union(
  pkgs.sqlite3(),
  tree({ "/etc/motd": file("Welcome\n") }),
  tree(Object.fromEntries(mounts.map((name) => [`/${name}`, tree({})]))),
);
const result = await build(root, { store: diskStore() });
const disk = blockDevice(await result.disk());

const agent = guestAgent();
await using machine = await bootMachine({ cpus: 1, devices: [disk, agent] });
const guest = await agent.init(machine);
await guest.fs.mkdir("/system");
await guest.mount("/dev/vda", "/system", { type: "erofs", flags: MountFlags.RDONLY });
await guest.enterRoot("/system");
await guest.run(["sqlite3", ":memory:", "select 1"]);
```

The guest moves `/dev`, `/proc` and `/sys` into the new root, so the tree needs
those directories.

`union()` fails if two trees disagree about a file. `merge(base, changes)` lets
the later one win, and `select(tree, "/usr/bin/sqlite3")` takes one file.

Some packages replace others' files, as xz does BusyBox's. Combine those with
`pkgs.lib.install()`, which decides as apk would:

```ts
const root = pkgs.lib.install(pkgs.busybox(), pkgs.xz(), pkgs.sqlite3());
```

## Make a disk image or an initramfs

```ts
export const image = pkgs.lib.erofs(root);
export const disk = pkgs.lib.ext4(root, { size: 256 * 1024 ** 2 });
export const initramfs = pkgs.lib.cpio(tree({ "/init": init }));
```

Each is a file. Equal trees give equal bytes, with every file owned by root and
dated 1980.

An EROFS image is read-only and as big as its files. An ext4 one is a disk of
the size you give, which a machine can write to.

An EROFS image with `{ compression: "deflate" }` is smaller. `"lzma"` is smaller still
and slower to read.

`pkgs.lib.apk.install()` also records what it installed, so that `apk` can
upgrade, add and remove packages on the running system:

```ts
import { merge } from "lowland/build";

const system = pkgs.lib.apk.install([pkgs.busybox(), pkgs.apkTools(), pkgs.vim()]);
export const image = pkgs.lib.erofs(merge(system, files), { compression: "deflate" });
```

## Make an APK repository

```ts
import * as pkgs from "lowland/pkgs";

export default pkgs.lib.apk.repository([pkgs.sqlite3(), pkgs.zlib()]);
```

Each package needs a `description` and a `license`, as an [SPDX
expression](https://spdx.org/licenses/). The packages and index are not signed.

## Use a shared cache

`lowland build` looks for each result in its local store, then in
https://cache.low.land, where our CI puts what it builds. If that can't be
reached, the build warns once and goes on without it.

```sh
lowland build ./system.ts --cache https://example.org/store/
lowland build ./system.ts --cache s3://my-bucket --push s3://my-bucket
```

`--cache` adds a store to look in first, and `--no-cache` leaves out
cache.low.land. `--push` copies results to a store as each step finishes, so a
build that fails later has shared the rest. It also sends what was built before
and isn't there yet. Both can be repeated, and `--offline` uses only the local
store.

An `https://` store can only be read. An `s3://` store is a bucket, or a
directory in one, on any service with S3's API. It needs `AWS_ACCESS_KEY_ID`,
`AWS_SECRET_ACCESS_KEY` and `AWS_ENDPOINT_URL` in the environment, and `--push`
fails before it builds anything if one is missing. Having them set never uploads
anything by itself. If the bucket has a public address, others can read it there
without a key.

From JavaScript, name the stores yourself:

```ts
import { build, httpStore, overlayStore, s3Store } from "lowland/build";
import { diskScratch, diskStore } from "lowland/node";

const store = overlayStore(diskStore(), httpStore("https://cache.low.land/"));
await build(app, { store, push: [s3Store("s3://my-bucket")], scratch: diskScratch() });
```

Stores are tried in order, and new results go to the first writable one. The
default `diskStore()` is a cache too: `lowland build` deletes what no build has
used for 30 days from it, but never from a directory that you name. Nothing is
deleted from a bucket.

Use only stores whose publisher you trust, because they decide which result a
build gets. A result is found by its recipe and inputs, not by the kernel or the
version of `lowland/build` that made it. If you change either of those, build
with a `--store` of its own, so that a later `--push` doesn't share what the
change made.
