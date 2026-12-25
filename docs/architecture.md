# Architecture

This repository builds the userspace and opinionated SDK for WebAssembly Linux. It holds the kernel's host library, `packages/lowland`, and owns the integration boundary: a kernel is only useful once it can boot a real root filesystem and run real programs.

## Package boundary

`lowland/machine`, published from this repository, owns the raw kernel-to-JavaScript ABI, Web Worker lifecycle, virtio transport, and core devices. The compiled kernel remains sourced from the Linux repository. The package remains useful without this distro and exposes devices as the extension point.

`lowland/guest` owns the guest agent and its host client, the supported root filesystem contract, and the APIs for running commands and moving data across the guest boundary. `guestAgent()` is a kernel plugin provider rather than another machine constructor: it contributes the GPT-wrapped agent EROFS, vsock transport, boot arguments, and readiness hook while retaining the bound guest capabilities on the returned object. The GPT partition label makes the agent disk independent of virtio device ordering using the kernel's standard `PARTLABEL` root lookup. Applications compose it with ordinary kernel plugins and call the kernel's sole `bootMachine()` function.

## Userspace

Target packages are built for `wasm32-unknown-linux-musl`; host packages build the toolchain, images, SDK, tests, and applications which embed the machine. The package set should make this distinction explicit without leaking cross-compilation mechanics into each package.

Packages are recipes in `packages/lowland/src/pkgs`, TypeScript values that describe commands to run and the root filesystem each one runs in. `lowland/build` runs them in Lowland machines, so a package is compiled on the system it is for, and keeps each result under a hash of everything that went into it. The first packages are built with two images from Nix, Clang with musl and libc++, and BusyBox, whose hashes are pinned in `lib/seed.json`. Everything else is built with those and other recipes.

Packages become native v3 binary APKs at the repository boundary, made by the guest's own apk. The site's build indexes them for booted guests, and has apk install its root filesystem from the same index into a conventional FHS tree with a real package database, so build-time and runtime installs use the same packages and solver.

Nix still builds the compilers, the kernel, the guest agent, the Rust toolchain, the SDK, and tests of these. Images for those tests have one constructor, `mkImage`: it takes derivations, resolves their declared `passthru.apk.depends` by name against the package scope, and asks host apk to install that closure. The tree is encoded as an immutable labeled EROFS image by default; `format = "ext4"` makes a writable one. The guest SDK accepts a block device from its caller and does not publish a system root filesystem of its own.

WebAssembly Linux has no `fork()`, `vfork()`, or `mmap()` family. Programs spawn children through an explicit `clone()` entry point followed by `execve()`, normally exposed as `posix_spawn()`. Ports should replace private allocation or file-reading uses of `mmap()` with the operation they require rather than provide an incomplete mmap emulation.

C++ exceptions and `setjmp`/`longjmp` both use WebAssembly exception handling in its standardized exnref encoding (`try_table`/`throw_ref`), not the legacy one (`try`/`catch`/`delegate`). Non-browser engines such as Wasmtime implement the standardized encoding, and engines are retiring the legacy one. exnref runs without flags on Node 24.15 and later, Chrome and Edge 137, Firefox 131 and Safari 18.4; older engines reject guest binaries at compile time. The Node 24, Chromium, Firefox and WebKit tests exercise both features. LLVM 23 still emits legacy by default for other targets; our fork selects exnref for `wasm32-unknown-linux-musl`. libc++abi, libunwind and every `setjmp` call site carry the encoding, so changing it means rebuilding the whole package set. musl's `longjmp` only uses `throw`, which both encodings share, and the kernel contains no exception handling. Guest handlers, including `catch (...)` and the cleanups that run destructors, cannot intercept the kernel ending a process image on `exit()` or `execve()`, because those halts are traps.

## Networking

`lowland/machine` provides a virtio-net NIC and a small learning Ethernet switch.
The switch is the primitive: NICs attached to the same switch exchange ordinary
Ethernet frames without involving the guest agent or host TCP/IP endpoint.

`lowland/network` builds an opinionated IPv4 network on that primitive.
`network.attach(agent)` returns a plugin which attaches a NIC, assigns a static
address in `192.0.2.0/24`, and configures the kernel's address and default route
after the agent becomes ready. Its JavaScript endpoint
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

A package's tests are shell scripts that run in a machine with the package installed, from `packages/lowland/test/pkgs.test.ts`. They pass or fail by their exit status.

Every guest test in Nix boots an APK-installed system disk. A single generic boot initramfs mounts that disk and hands control to its installed `/init`; test programs and support tools arrive through APKs, so even early kernel/libc and browser stress tests exercise package construction and ownership. A test passes or fails by its exit status: on test disks the boot initramfs starts a small PID 1, `vm-test-init`, which runs `/init` as its child, sends its wait status to the host over vsock, and powers the machine off. A small Node runner turns that into distinct results for a test failure (non-zero exit or a fatal signal), a kernel panic, a timeout, and a harness error such as a power-off without a status. The tests of apk-tools install conflicting userland packages by name from an index, proving dependency and replacement metadata through the target apk implementation.

Consumer tests boot the production root filesystem and exercise the packaged SDK and guest agent through `node:test`. They test the same command, file, device, and lifecycle APIs that applications use. The early boot oracle remains below them so a broken agent cannot hide whether the kernel booted at all.
