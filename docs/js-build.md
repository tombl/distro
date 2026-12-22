# Building packages and composing trees

The build engine and the package collection live in the same npm package as
the runtime. A recipe is an ordinary function. An application can import the
collection, override a dependency and export its own artifact.

```ts
import { build, file, memoryStore, tree, union } from "lowland/build";
import * as pkgs from "lowland/pkgs";

const root = union(
  pkgs.sqlite3(),
  tree({ "/etc/motd": file("Hello from Lowland\n") }),
);
const result = await build(root, { store: memoryStore() });
const disk = await result.disk();
```

This makes a minimal disk containing the SQLite shell and a message. The
embedder supplies the machine, devices and init. The runtime only needs block
storage and has no dependency on recipes, stores or the distribution service.

## One build, several consumers

The [SQLite recipe](https://github.com/tombl/distro/blob/main/packages/lowland/src/pkgs/sqlite3/recipe.ts) compiles
once. It puts the executable in `$out` and the headers and archive in `$dev`.
Each directory has its own filesystem layout, rooted at `/`.

```text
source.json ── lib.source ──► /build ──┐
seed ─────────────────────────────────┼─► exec ─┬─ /out/out ─► select ─► sqlite3().output
zlib() ───────────────────────────────┘        └─ /out/dev ─► select ─► sqlite3().dev.output
```

A package is an artifact. Using it as a tree includes the dependencies of
that particular output, recursively. Only the package library knows about
dependencies. The engine sees ordinary tree operations.

| Expression | Files available to its consumer |
| --- | --- |
| `pkg` | Main installation and its runtime dependencies |
| `pkg.output` | Main installation alone |
| `pkg.dev` | Development files and their own dependencies |
| `pkg.dev.output` | Development files alone |

`buildDeps` are visible while the recipe runs. Each brings the dependencies
needed to use it. The package's own `runtimeDeps` only enter the result.
List a dependency in both places when both consumers need it.

For example, a downstream executable linking `libarchive.a` may also need
`libz.a` to resolve references to zlib. Its recipe can depend on
`libarchive().dev` alone if the archive recipe declares the following.

```ts
buildDeps: [zlib],
outputs: { dev: { runtimeDeps: [zlib] } },
```

The linker still needs the flags `-larchive -lz`. Neither archive goes into the
executable's runtime tree. For self-contained development files, use
`outputs: { dev: true }`. The static zlib package has a single
output containing its archive and headers. Data needed at runtime can stay
alongside a binary or be an explicit runtime dependency.

Use separate recipes for independent builds. Use additional outputs only
when one command produces several useful sets of files. Output names become
shell variables and typed package properties. The engine has one output
directory per command and no concept of subpackages.

## Writing a recipe

```ts
import * as pkgs from "lowland/pkgs";
import pin from "./source.json" with { type: "json" };
import { host } from "lowland/build";

export default pkgs.lib.pkg(({ zlib = pkgs.zlib() }) => ({
  name: "example",
  version: pin.version,
  src: pkgs.lib.source(pin, {
    patches: [host(new URL("./port.patch", import.meta.url))],
  }),
  buildDeps: [zlib],
  outputs: { dev: true },
  build: `
    make -j"$CORES"
    install -Dm755 example "$out/usr/bin/example"
    install -Dm644 example.h "$dev/usr/include/example.h"
  `,
}));
```

`lib.pkg` memoizes calls without arguments. Overrides evaluate a fresh
description. Both paths share the content cache. Keep reads of the package
namespace inside the recipe function, including its default arguments. This
lets the collection re-export recipes that refer back to it without reading
an uninitialized binding. An actual loop of package dependencies is still
a recipe error.

The [source pin](https://github.com/tombl/distro/blob/main/packages/lowland/src/pkgs/zlib/source.json) holds a URL,
integrity digest, version and optional update metadata. Update tools can
rewrite that JSON without touching local patches. `lib.source` checks the
archive, unpacks it and applies patches in order. `host` reads an unpinned
asset afresh at build time through the platform adapter. Use a pinned fetch
for upstream downloads. Node also supports local directories and symlinks.

## Files, package groups and APKs

A package can supply its tree directly or group dependencies without a
build command. Here the base package brings in a file and the CA bundle.

```ts
import { file, symlink, tree } from "lowland/build";
import { caCertificates, lib } from "lowland/pkgs";

const config = lib.pkg(() => ({
  name: "config",
  version: "1",
  output: tree({
    "/etc/motd": file("Welcome\n"),
    "/etc/issue": symlink("motd"),
  }),
}));
const base = lib.pkg(() => ({
  name: "base",
  version: "1",
  runtimeDeps: [config(), caCertificates()],
  apk: { description: "Base system", revision: 1 },
}));

export default base();
export const archive = lib.apk(base());
export const repo = lib.apk.repository([base(), config(), caCertificates()]);
```

The default export is a tree with all three packages. `archive` is an
unsigned APK containing only the base package's own files (none here).
It records direct dependencies by name so apk can install them. `repo`
is a tree with an unsigned index and exactly the listed APKs under
`wasm32/`. Signing and installing are separate steps. A package's optional
`license` is an SPDX expression. Put packaging details such as `revision`,
`provides` and `replaces` in `apk`. Changing those leaves the build intact.

## Tree operations and storage

Constructing a graph does no I/O. Building it resolves directory metadata
and checks conflicts. A directory record names its immediate children by
kind, mode and content or symlink target. Equal subtrees can be shared.

- `union(a, b, c)` combines compatible directories and coalesces identical
  entries. Disagreements report the path and the inputs responsible.
- `merge(base, changes)` gives later entries precedence. Directories merge
  recursively. A file replacing a directory hides its old contents.
- `select(root, "/usr/bin/example")` returns the entry at that path without
  following links. To keep the layout of a few known files, place each
  selection at the same path in `tree`. The new parent directories use
  default modes. A glob language can wait for a real consumer.

A tree's identity is independent of file packing. The store holds directory
records and either loose files or indexed EROFS packs. Combining trees
doesn't copy the files. `result.disk()` constructs a virtual EROFS block
device over those bytes. This still creates filesystem metadata and can
read and verify packs. It avoids writing a contiguous image.

```ts
import { build, httpStore, overlayStore, select } from "lowland/build";
import { diskStore } from "lowland/node";
import { sqlite3 } from "lowland/pkgs";
import { writeFile } from "node:fs/promises";

const store = overlayStore(diskStore(), httpStore("https://example.org/store/"));
const shell = await build(select(sqlite3(), "/usr/bin/sqlite3"), { store });
await writeFile("sqlite3", (await shell.read()).stream(), { mode: 0o755 });
```

Stores are searched in order. Writes and objects fetched on demand go to
the first writable store. Remote result references stay remote. Reading a
reference alone gives no guarantee that every byte is available offline.
Use a trusted publisher for build results. Digests verify content, while
the publisher vouches for which result corresponds to a command.

A command is keyed by its realized inputs, command, environment, working
directory and executor identity. A change that rebuilds zlib but produces
the same development tree leaves SQLite cached. A change to a runtime-only
asset changes the composed root without invalidating the compilation.

## Planned distribution

The seed currently includes build tools beyond LLVM, musl and BusyBox.
Move tools to recipes incrementally and remove them from the seed as their
consumers switch over. Serve prebuilt results through a read-only HTTP
store. Applications can distribute their finished images independently.

The planned format helpers are recipes using guest tools. EROFS and cpio
consume a tree. APK consumes a package so it can archive just `.output` and
encode the direct dependencies. A mutable installation and its package
database belong to a running machine. The internal EROFS pack writer has a
separate job from a distributable image builder.

## Building from the command line

Save this module as `./system.ts`.

```ts
import { file, tree } from "lowland/build";

const greeting: string = "Hello from Lowland";
export const hello = file(`#!/bin/sh
echo '${greeting}'
`, { mode: 0o755 });
export default tree({ "/usr/bin/hello": hello });
```

```sh
lowland build ./system.ts
lowland build ./system.ts -o system
lowland build ./system.ts hello -o hello
lowland image -p busybox -f ./hello:/usr/bin/hello:0755 -o app.erofs
lowland run --image app.erofs -- /usr/bin/hello
```

The first command builds the default export and warms the cache. The next
two write a directory and an executable file. The last two assemble a
complete image from that file and BusyBox, then run it. The image command
needs network access for named packages. Use a local APK for an offline build.
The agent ships separately in the initramfs.

```text
Usage: lowland build [OPTIONS] MODULE [EXPORT]

  -o, --output PATH     Create a file, directory or symlink. Use - for file bytes.
  -j, --jobs N          Run at most N build machines concurrently (default 1)
      --shell WHEN      Open a shell instead, on-error or after
      --store DIR       Use a persistent local store
      --cache URL       Consult an HTTP store after the local store (repeatable)
      --no-cache        Don't look for finished builds in https://cache.low.land
      --no-scratch      Give build tools empty temporary cache directories
      --offline         Disable remote stores and source downloads by the engine
      --plain           Use text prefixes without live status (default in pipes)
  -q, --quiet           Show errors only
  -v, --verbose         Also show commands and cache keys
      --json            Write the result as JSON
  -h, --help            Show help
```

Node resolves the module as an import from the current directory, with
its usual TypeScript support. Use a relative path like `./system.ts` or
a package specifier like `lowland/pkgs`. There is no index file search.
Select one export by name, as in `lowland build lowland/pkgs sqlite3`.
The CLI accepts an artifact or a recipe it can call with no arguments.
Only import trusted modules. Their code runs on the host, even in
`--offline` mode. That flag governs the build engine's network requests.

Before running a command, the CLI looks for its result in the local store,
then in each `--cache`, then in `https://cache.low.land/`, where Lowland's own
builds are published. It sends the command's key, which is a hash. If the
published cache can't be reached, the build goes on without it. Turn it off
with `--no-cache`.

Choose a new path for `-o`. The extension has no effect on the result.
A tree becomes a directory even if the name ends in `.erofs`. A file
keeps its ordinary permission bits. The CLI drops setuid and setgid.
Use `--json` to get the kind and digest, or the target for a symlink.
Without `--json` or `-o -`, the CLI leaves stdout free. These two options
are mutually exclusive and neither can share stdout with a shell.

### Progress and debugging

Logs go to stderr with the step name on every line. On a terminal the
lines stay in scrollback and a small live display below them lists active
steps and their dependants after one second. For example,
`zlib → sqlite3` means SQLite
is waiting for zlib. Each machine gets four virtual CPUs and package
recipes receive `CORES=4`. The job limit only changes concurrency, so
changing it preserves cache keys.

Interactive builds use the same mounts, working directory and environment
as ordinary builds. Use a terminal for stdin and stdout.

- `--shell instead` opens a shell in place of the selected command. It
  produces no output artifact and returns the shell's exit status.
- `--shell after` opens the shell after the command finishes. A successful
  command's output is captured before the shell opens.
- `--shell on-error` opens the shell where a step failed, including in a
  dependency. The build still fails when the shell exits.

The first two modes require a package or a single command, possibly
selected through a path. They rerun that step and reuse cached inputs.
Interactive edits never enter the result store. They can change scratch directories.

### Incremental builds

Use `cache: lib.ccache()` in a C or C++ recipe to build ccache, put its
compiler wrappers on `PATH` and mount a writable directory at
`/cache/ccache`. The package name is the default cache ID. Pass an explicit
ID such as `lib.ccache("llvm")` to share it across related recipes. The
helper sets a 1 GiB target per ID. Programs that invoke a compiler by
absolute path bypass the wrappers.

```ts
import { build } from "lowland/build";
import { diskScratch, diskStore } from "lowland/node";
import app from "./app.ts";

await build(app(), { store: diskStore(), scratch: diskScratch() });
```

The CLI keeps scratch directories under `$XDG_CACHE_HOME/lowland/scratch`
by default, independently of `--store`. Use `--no-scratch` or omit
`scratch` in JavaScript to start each machine with empty cache directories.
Existing build results can still be reused.

For a different tool, a raw command can declare
`caches: { "/cache/objects": "my-project" }`. Only the mount path enters
the step's key. Use this for tools whose results are identical with a
cold, warm or partially written cache. Each ID names a live directory.
Concurrent machines see each other's changes. File locks do not coordinate
between machines. Failures, cancellation and interactive shells can leave
writes behind. Keep unrelated projects separate and use tools that check
entries or publish them with atomic renames. Tools manage their own size
limits. You can delete scratch directories while builds are idle.

### Cache lifetime

The CLI uses weekly directories under `$XDG_CACHE_HOME/lowland/build/cli`,
falling back to `~/.cache/lowland/build/cli`. The first build of each new
week starts cold. Later builds remove earlier weeks once no build is
using them. Clearing whole directories keeps a cached tree and its files
together. There is no byte limit within a week.

Use `--store DIR` to share a store with `diskStore(DIR)` or keep inputs
for offline use. The CLI leaves cleanup of that directory to you.
Outputs copied out with `-o` survive cache eviction.

To supply a local compiler seed from this repository, build the image
and import it into the store used for package builds. The store hashes
the image. Only the pinned bytes satisfy the recipe.

```sh
nix build .#build-seed
node --input-type=module <<'JS'
import { openAsBlob } from "node:fs";
import { diskStore } from "lowland/node";
await diskStore("./store").put(await openAsBlob("result"));
JS
lowland build lowland/pkgs sqlite3 --store ./store -o sqlite-root
```

This still downloads any missing source archives. After the first
successful build, repeat with `--offline` and omit the output path to
check that all inputs are available locally.

### Booting an image

`lowland run --image PATH` boots one complete image. With no image it uses
the bundled root. The root gets a temporary writable overlay. Writes
disappear at exit. Use `-v SRC:DST` to share a directory or mount another
disk for persistence. See `lowland run --help` for mount modes and networking.
An embedder can attach a built tree directly with `blockDevice(await result.disk())`.
