# Architecture

This repository builds the userspace and opinionated SDK for WebAssembly Linux. It holds the kernel's host library, `packages/lowland`, and owns the integration boundary: a kernel is only useful once it can boot a real root filesystem and run real programs.

## Package boundary

`lowland/machine`, published from this repository, owns the raw kernel-to-JavaScript ABI, Web Worker lifecycle, virtio transport, and core devices. The compiled kernel remains sourced from the Linux repository. The package remains useful without this distro and exposes devices as the extension point.

`lowland/guest` owns the guest agent and its host client, and the APIs for running commands and moving data across the guest boundary. `guestAgent()` is a kernel plugin provider rather than another machine constructor: it contributes an initramfs holding the agent, and the vsock transport. Applications compose it with ordinary kernel plugins, call the kernel's sole `bootMachine()` function, and then `agent.init(machine)` for a session with the guest. The agent runs as PID 1 and mounts only `/dev`: the host mounts everything else, including the root the guest moves into with `enterRoot()`.

## Userspace

Target packages are built for `wasm32-unknown-linux-musl`; host packages build the toolchain, images, SDK, tests, and applications which embed the machine. The package set should make this distinction explicit without leaking cross-compilation mechanics into each package.

The wasm stdenv keeps the usual single-output derivations; Nix remains the build language and dependency solver for the build itself. It compiles FHS paths into target packages, stages installation under each Nix output, and strips wasm debug data during fixup. Packages become runtime artifacts at the repository boundary: each derivation is converted into a native v3 binary APK (metadata is optional and lives on the derivation's `passthru.apk`) without rewriting its payload. Instead, packaging fails on every remaining Nix store reference so the producing package or standard environment must be corrected. The published `repository` indexes those artifacts for booted guests. Images have one constructor, `mkImage`: it takes derivations, resolves their declared `passthru.apk.depends` by name against the package scope, and asks host apk to install that closure into a conventional FHS tree with a real package database, so build-time and runtime installs use the same packages and solver. Product configuration is layered on top as `files` and `links`, and the tree is encoded as an immutable labeled EROFS image by default; `format = "ext4"` remains available for the later persistent installation path. The APK, repository, and encoding steps behind it are private to the scope. Product disks remain owned by their consumers as `site.rootfs` and `runner.rootfs`, and are booted directly as block devices without a shared initramfs bundle. The guest SDK accepts a block device from its caller and does not publish a system root filesystem of its own.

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

Every guest test boots an APK-installed system disk. A single generic boot initramfs mounts that disk and hands control to its installed `/init`; test programs and support tools arrive through APKs, so even early kernel/libc and browser stress tests exercise package construction and ownership. A test passes or fails by its exit status: on test disks the boot initramfs starts a small PID 1, `vm-test-init`, which runs `/init` as its child, sends its wait status to the host over vsock, and powers the machine off. A small Node runner turns that into distinct results for a test failure (non-zero exit or a fatal signal), a kernel panic, a timeout, and a harness error such as a power-off without a status. The package-manager checks additionally install conflicting userland packages by name from an embedded index, proving dependency and replacement metadata through the target apk implementation.

Consumer tests boot the production root filesystem and exercise the packaged SDK and guest agent through `node:test`. They test the same command, file, device, and lifecycle APIs that applications use. The early boot oracle remains below them so a broken agent cannot hide whether the kernel booted at all.
