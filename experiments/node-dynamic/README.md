# Experiment: a dynamically linked Node with the JIT

This branch is an experiment. Nothing should be based on it.

It builds the Node of `packages/lowland/src/pkgs/node` with `-fPIC`, linked with
`-pie -rdynamic`, so that `process.dlopen()` loads native addons. The recipe
itself is unchanged. The toolchain, the kernel and the libraries are those of
4eea57175246df8688847b5e88cde00ce676c2e9, which `deps.nix` pins.

The compiler runs on the build machine. The programs that the build makes and
runs, such as mksnapshot, run in a Lowland guest.

```sh
./prepare.sh           # the toolchain and four patched trees, in ~/nodebuild
./run-build.sh static  # first, as the others use its mksnapshot; logs to /tmp
./run-build.sh dynamic # about 12 minutes each on 16 CPUs
./run-build.sh nopic   # static without position-independent code, to compare
./run-build.sh icu     # dynamic, with --with-intl=small-icu
./pack.sh icu node.tar.xz  # that program and its libraries
```

`g.sh --cpus 4 -- COMMAND` runs a command in a guest, in `~/nodebuild/share`.
Build the test addon there first:

```sh
cd ~/nodebuild/share
../sdk/bin/clang -O2 -fPIC -shared -DNODE_GYP_MODULE_NAME=hello \
  -I../dynamic/src hello.c -o hello.node
```

- `./node-dynamic hello.mjs hello.node`: a Node-API addon, also in a worker.
- `./node-dynamic pty.mjs ./node-pty`: terminals. `node-pty` and `addons` come
  from `experiments/code` on `experiment/vscode-megamerge`.
- `./node-dynamic processes.mjs`: IPC, a socket passed to a child, WebSocket
  upgrades and workers. `fetch()` fails, as in the static build.
- `./node-icu properties.mjs`: Unicode property classes, which need ICU.
- `hot.mjs`, `regexps.mjs` and `batteries.mjs`: the recipe's own tests.

`bench.mjs` measures the programs in turns, and `summary.mjs` prints the medians.
Octane has to be in `~/nodebuild/share/octane`.

## What differs from the recipe

- `--dest-os=linux`: otherwise gyp takes `__wasm__` for an operating system of
  its own, and leaves out the flags for Linux.
- `llhttp.patch`: `-rdynamic` keeps functions that call imports which only
  Undici's build of llhttp has.
- `icu.patch`: ICU reads its data files without `mmap()`.
- `main-tls.cc`, in static programs only: works around `bugs/static-pic-tls`.

## What it costs

`static` is as the recipe links it. Its objects are position-independent too, as
Node's own build files pass `-fPIE`. `nopic` has none of that. None of the three
has Intl. Sizes are after `llvm-strip --strip-debug`.

| | static | nopic | dynamic |
| --- | --- | --- | --- |
| Program | 62.4 MB | 61.0 MB | 67.5 MB, and 2.2 MB of libraries |
| Program, xz -6 | 7.8 MB | 7.7 MB | 8.7 MB |
| First `node -e 0` after boot | 0.67 s | 0.65 s | 0.72 s |
| Later `node -e 0` | 0.30 s | 0.30 s | 0.32 s |
| Octane | 22,171 | 22,772 | 20,592 |
| Octane without the JIT | 1,588 | 1,546 | 1,399 |

These are medians of six rounds, and of four without the JIT, on 16 CPUs with
nothing else running and 4 CPUs in the guest. Each round ran every program once.
Against static, dynamic scored 7% less on Octane (from 9% less to 2.5% more), and
12% less without the JIT (11% to 13%). Single benchmarks of Octane vary too much
from run to run to compare. All of the results are in `results-*.jsonl`.

A likely cause, not measured: each bytecode handler finds V8's registers, which
are thread-local, through a function that the linker adds and that loads from
memory. In a static program that is one read of a global.

With small-icu the dynamic program has 76.4 MB instead of 67.5 MB, 10.6 MB
instead of 8.7 MB with xz, and starts in the same time to within 0.01 s.
