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

## Package a Go program

`lib.go()` gives a recipe its `src`, `root`, `env` and `build`:

```ts
import modules from "./modules.json" with { type: "json" };

export default pkgs.lib.pkg(() => ({
  name: "example",
  version: pin.version,
  description: "Print an example",
  license: "MIT",
  ...pkgs.lib.go(pkgs.lib.source(pin), modules, {
    packages: ["./cmd/example"],
    variables: { "main.version": pin.version },
  }),
}));
```

`modules.json` has the hash of each module's archive. In a checkout,
`node scripts/go-modules.ts example ./cmd/example` in `packages/lowland` writes it
from the recipe's `source.json`. The build checks the same archives against the
source's own `go.sum`.

Builds use pure Go with `CGO_ENABLED=0`. The build applies our linux/wasm32
port of `golang.org/x/sys` after Go checks the original module. A newer
version than the one in [ports.ts](../packages/lowland/src/pkgs/go/ports.ts)
needs a new port.

- Calls that require an MMU, including `Mmap`, `Mprotect` and `Mlock`, fail to
  compile.
- A loop that calls no function keeps its processor until it ends.
- Of the attributes in `syscall.SysProcAttr`, only those for sessions, process
  groups and terminals work. A program can't start another as a different user.

## Find out why a build fails

The error ends with the last output of the step that failed. `--verbose` also
shows each step's command.

## Boot a machine from a tree

```ts
import { build, file, tree, union } from "lowland/build";
import { guestAgent, MountFlags } from "lowland/guest";
import { blockDevice, bootMachine } from "lowland/machine";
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
await using machine = await bootMachine({ cpus: 1, plugins: [disk, agent] });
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

```ts
import { build, httpStore, overlayStore } from "lowland/build";
import { diskScratch, diskStore } from "lowland/node";

const store = overlayStore(diskStore(), httpStore("https://example.org/store/"));
await build(app, { store, scratch: diskScratch() });
```

Stores are tried in order, and new results go to the first writable one. The
default `diskStore()` is a cache too: `lowland build` deletes what no build has
used for 30 days from it, but never from a directory that you name. Use only
stores whose publisher you trust, because they decide which result a build gets.
From the command line, use `--cache URL`.
