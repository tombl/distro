# Architecture

This repository builds the userspace and opinionated SDK for WebAssembly Linux. It holds the kernel's host library, `packages/lowland`, and owns the integration boundary: a kernel is only useful once it can boot a real root filesystem and run real programs.

## Package boundary

`lowland/machine`, published from this repository, owns the raw kernel-to-JavaScript ABI, Web Worker lifecycle, virtio transport, and core devices. The compiled kernel remains sourced from the Linux repository. The package remains useful without this distro and exposes devices as the extension point.

`lowland/guest` owns the guest agent and its host client, and the APIs for running commands and moving data across the guest boundary. `guestAgent()` is a kernel plugin provider rather than another machine constructor: it contributes an initramfs holding the agent, and the vsock transport. Applications compose it with ordinary kernel plugins, call the kernel's sole `bootMachine()` function, and then `agent.init(machine)` for a session with the guest. The agent runs as PID 1 and mounts only `/dev`: the host mounts everything else, including the root the guest moves into with `enterRoot()`.

## Userspace

Programs for the guest are built for `wasm32-unknown-linux-musl` by the recipes in `packages/lowland/src/pkgs`, inside Lowland machines; [Package recipes](packages.md) describes them. Nix builds what recipes need: the kernel, the guest agent, and seeds holding a compiler and BusyBox. It also builds the kernel and toolchain tests, and the images they boot.

`lib.apk` turns a built package into a native v3 binary APK, with its dependencies, licence and description from the recipe. `apps/site/repository.ts` makes one for every recipe and indexes them for booted guests. `lib.apk.install` installs packages into a tree with a package database, with the guest's own `apk`, so build-time and runtime installs use the same packages and solver, and `lib.erofs` or `lib.ext4` packs a tree as a disk. `apps/site/rootfs.ts` describes the site's disk. Disks are booted directly as block devices, without a shared initramfs bundle. The guest SDK accepts a block device from its caller and does not publish a root filesystem of its own.

The Nix side has its own copies of these steps for its tests. The wasm stdenv compiles FHS paths into packages and strips wasm debug data during fixup, `buildApk` fails on every remaining Nix store reference, and `mkImage` installs packages into a disk with the host's `apk`.

WebAssembly Linux has no `fork()`, `vfork()`, or `mmap()` family. Programs spawn children through an explicit `clone()` entry point followed by `execve()`, normally exposed as `posix_spawn()`. Ports should replace private allocation or file-reading uses of `mmap()` with the operation they require rather than provide an incomplete mmap emulation.

A program is one wasm module that imports its memory (`env.memory`) and function table (`env.__indirect_function_table`), and puts its entry point in slot 3 of the table. Slots 0 to 2 stay empty, because signal handlers use those values for `SIG_DFL`, `SIG_IGN` and `SIG_HOLD`. Loading a program only fills table slots, so each thread can load it again into a table of its own: it has no start function and no active data, and its entry point fills the memory. `wasm-ld` writes this form for `wasm32-unknown-linux-musl`. The kernel reads the headers, refuses anything else with `ENOEXEC`, and decides what a program may import. The JavaScript host only compiles modules, allocates memories and tables, and instantiates one into the other when the kernel says so.

A program can map more code while it runs. `tmap()` puts a module, from a file or from memory, onto free slots of the function table, as `mmap()` puts a file into memory, and `tunmap()` removes it. Every thread gets the same functions at the same slots, so a slot is a function pointer that any of them can call. Shared libraries build on this: a program linked with `-pie` names its loader, `/lib/ld-musl-wasm32.so.1`, which is also musl's shared libc. The kernel starts the loader with the program as an open file, and the loader maps the program and its libraries. The modules carry ELF's dynamic section as data, so musl's usual loader reads them. Programs are static without `-pie`. A static program keeps its stack pointer, thread pointer and exception tags to itself, so there `tmap()` refuses a module that imports them, with `ENOEXEC`.

C++ exceptions and `setjmp`/`longjmp` both use WebAssembly exception handling in its standardized exnref encoding (`try_table`/`throw_ref`), not the legacy one (`try`/`catch`/`delegate`). Non-browser engines such as Wasmtime implement the standardized encoding, and engines are retiring the legacy one. exnref runs without flags on Node 24.15 and later, Chrome and Edge 137, Firefox 131 and Safari 18.4; older engines reject guest binaries at compile time. Lowland itself needs Safari 27.0 or later. The Node 24, Chromium, Firefox and WebKit tests exercise both features. LLVM 23 still emits legacy by default for other targets; our fork selects exnref for `wasm32-unknown-linux-musl`. libc++abi, libunwind and every `setjmp` call site carry the encoding, so changing it means rebuilding the whole package set. musl's `longjmp` only uses `throw`, which both encodings share, and the kernel contains no exception handling. Guest handlers, including `catch (...)` and the cleanups that run destructors, cannot intercept the kernel ending a process image on `exit()` or `execve()`, because those halts are traps.

## Networking

`lowland/machine` provides a virtio-net NIC and a small learning Ethernet switch.
The switch is the primitive: NICs attached to the same switch exchange ordinary
Ethernet frames without involving the guest agent or host TCP/IP endpoint.

`lowland/network` builds an opinionated IPv4 network on that primitive.
`network.attach(agent)` returns a plugin which attaches a NIC, assigns a static
address in `192.0.2.0/24`, and has the kernel configure the address and default
route as it boots, with an `ip=` argument. Its JavaScript endpoint
implements ARP, IPv4, TCP, UDP, and DNS. TCP connections to addresses outside
the virtual subnet are proxied through the caller's `connectTcp` adapter, which
can be implemented with Node's `net.connect`. The gateway address maps to the
host's loopback address. UDP proxying to arbitrary hosts is intentionally not
part of the first cut.

Each attachment exposes its assigned address and host connection API. Calling
`attach()` on the same `createNetwork()` result for multiple agents joins their
NICs to one switch. Omitting a network attachment starts the machine without a
NIC; network creation and ownership remain with the caller.

## Testing

The distro owns integration tests because kernel smoke tests require the same libc, init, filesystem, and programs that users run.

The tests of a package are Node tests beside its recipe: they boot a machine from the package and run commands in it through the guest agent.

The kernel's and toolchain's tests boot an APK-installed system disk from Nix. A single generic boot initramfs mounts that disk and hands control to its installed `/init`; test programs and support tools arrive through APKs, so even early kernel/libc and browser stress tests exercise package construction and ownership. A test passes or fails by its exit status: on test disks the boot initramfs starts a small PID 1, `vm-test-init`, which runs `/init` as its child, sends its wait status to the host over vsock, and powers the machine off. A small Node runner turns that into distinct results for a test failure (non-zero exit or a fatal signal), a kernel panic, a timeout, and a harness error such as a power-off without a status. `apps/site/repository.test.ts` installs every published package from a signed repository, each beside all the others, through the guest's own `apk`.

Consumer tests boot the production root filesystem and exercise the packaged SDK and guest agent through `node:test`. They test the same command, file, device, and lifecycle APIs that applications use. The early boot oracle remains below them so a broken agent cannot hide whether the kernel booted at all.
