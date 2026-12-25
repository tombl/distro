# Experiment: a dynamically linked Node with the JIT

This branch is an experiment. Nothing should be based on it.

It builds the Node of `packages/lowland/src/pkgs/node` with `-fPIC`, linked with
`-pie -rdynamic`, so that `process.dlopen()` loads native addons. The recipe
itself is unchanged. The toolchain, the kernel and the libraries are those of
4eea57175246df8688847b5e88cde00ce676c2e9, which `deps.nix` pins.

The compiler runs on the build machine. The programs that the build makes and
runs, such as mksnapshot, run in a Lowland guest.

```sh
./prepare.sh           # the toolchain and three patched trees, in ~/nodebuild
./run-build.sh static  # first, as the others use its mksnapshot; logs to /tmp
./run-build.sh dynamic # about 12 minutes each on 16 CPUs
./run-build.sh nopic   # static without position-independent code, to compare
./pack.sh node.tar.xz  # the dynamic program and its libraries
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
- `hot.mjs`, `regexps.mjs` and `batteries.mjs`: the recipe's own tests.

`bench.mjs` measures the programs in turns, and `summary.mjs` prints the medians.
Octane has to be in `~/nodebuild/share/octane`.

## What differs from the recipe

- `--dest-os=linux`: otherwise gyp takes `__wasm__` for an operating system of
  its own, and leaves out the flags for Linux.
- `llhttp.patch`: `-rdynamic` keeps functions that call imports which only
  Undici's build of llhttp has.
- `main-tls.cc`, in static programs only: works around `bugs/static-pic-tls`.
