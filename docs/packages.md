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
bytes.

| Expression | Contains |
| --- | --- |
| `pkg` | The package and its runtime dependencies |
| `pkg.output` | The package alone |
| `pkg.dev` | Its development files and what they need |

## Replace fork()

A WebAssembly function can't return twice, so there is no `fork()`, `vfork()` or
`daemon()`. A call to one fails to compile. Patch each place that calls it, in
the terms of that program: there is no helper to share between packages.

First see what the child does:

- **It runs another program.** Use `posix_spawn()`, with file actions for its
  descriptors and attributes for its signals and process group.
- **It does more before `exec`, or never calls it.** Use `clone()` without
  `CLONE_VM`. The child is a copy of the process, but starts in a function that
  you give it, and exits with what that returns.

```c
struct child { int fd; char **argv; };

static int run_child(void *arg)
{
	struct child *child = arg;

	dup2(child->fd, STDIN_FILENO);
	setsid();
	execvp(child->argv[0], child->argv);
	return 127;
}

static pid_t start_child(struct child *child)
{
#ifdef __wasm__
	char *stack = malloc(CHILD_STACK);
	pid_t pid = -1;

	if (stack)
		pid = clone(run_child, stack + CHILD_STACK, SIGCHLD, child);
	free(stack);
	return pid;
#else
	pid_t pid = fork();

	if (pid == 0)
		_exit(run_child(child));
	return pid;
#endif
}
```

Both ways run the same function, so only the start differs.

- The parent frees the stack at once, as the child has its own copy. 64 KiB is
  enough to call `exec`; a child that goes on as the program needs 8 MiB.
- Where the child would return into the caller, as a daemon does, move what
  comes after the call into a function and pass that along. The child never sees
  what the caller would assign, such as a global variable that a signal handler
  reads, so set that too. If the callers are other programs, leave the function
  out of the headers, so that they fail to build.
- `clone()` can only copy a process that has one thread. From one with more,
  `CLONE_VM | CLONE_VFORK` shares the memory until the child calls `exec`. The
  child must not change that memory: prepare its arguments and environment
  before.
- `fflush()` before you start a child that prints or calls `exit()`, as with
  `fork()`.
- A `configure` script finds no `fork()`, and may leave a feature out without
  saying so. Search the source for `HAVE_FORK` and `HAVE_WORKING_FORK`, and test
  what they guard. `system()`, `popen()` and `posix_spawn()` work. If your patch
  makes "yes" the right answer, set `ac_cv_func_fork=yes` in a copy of the file
  that `$CONFIG_SITE` names: that file wins over the command line.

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

Stores are tried in order, and new results go to the first writable one. Use only
stores whose publisher you trust, because they decide which result a build gets.
From the command line, use `--cache URL`.
