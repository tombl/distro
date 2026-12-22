# Architecture

This repository builds the userspace and opinionated SDK for WebAssembly Linux. It depends on the kernel host package, but owns the integration boundary: a kernel is only useful once it can boot a real root filesystem and run real programs.

## Package boundary

`lowland/machine`, the machine layer of the `lowland` package published from this repository, owns the raw kernel-to-JavaScript ABI, Web Worker lifecycle, virtio transport, and core devices. The compiled kernel remains sourced from the Linux repository. The layer remains useful without this distro and exposes devices as the extension point.

The guest layer, `lowland/guest`, owns the guest agent and its host client, the supported root filesystem contract, and the APIs for running commands and moving data across the guest boundary. `guestAgent()` is a kernel plugin provider rather than another machine constructor: it contributes the agent as an initramfs, its vsock transport, a device for each source in its mount table, and the hook that boots the guest, while retaining the bound guest capabilities on the returned object. Mount table disks carry virtio serials, so the boot is independent of virtio device ordering. Applications compose it with ordinary kernel plugins and call the kernel's sole `bootMachine()` function.

## Userspace

Clang builds guest programs for `wasm32-unknown-linux-musl`. Rust uses
`wasm32-lowland-linux-musl` to distinguish Lowland from WALI. Both use the same
musl headers and libraries. Go targets `linux/wasm` and adapts its types to the
32-bit system call ABI. Compilers, build scripts and image tools run on the host.

The Wasm stdenv compiles FHS paths into programs and stages their installation
under the derivation output. `mkApk` turns that output into a v3 binary APK and
rejects Nix store references. Declare package metadata in `passthru.apk`.
The public repository indexes signed APKs for installation in a running guest.

`mkImage` resolves the requested packages and their `passthru.apk.depends` entries
from the package scope. The host's apk installs them into the image, including
the package database. Then `mkImage` adds any `files` and `links` and encodes the
tree as EROFS by default, or ext4 on request. An image built from files or links
alone skips the repository and package database.

`Linux.create()` composes `bootMachine()` with `guestAgent()`, an entropy device and
the requested plugins. It mounts the bundled image under a temporary writable
overlay. The image includes BusyBox, apk-tools and CA certificates. The agent
lives in an initramfs, so a caller's own root image can contain just one program.

A child can start in a function supplied to `clone()` or run a new executable
through `posix_spawn()`. WebAssembly exposes linear memory to the host and keeps
the active call stack private. This lets a single-threaded parent copy its
memory into a child, while the libc `fork()` and `vfork()` interfaces would also
require resuming the parent's call stack. For porting advice, see
[What runs, and what doesn't](https://docs.low.land/what-runs/).

C++ exceptions and `setjmp`/`longjmp` both use WebAssembly exception handling in its standardized exnref encoding (`try_table`/`throw_ref`), not the legacy one (`try`/`catch`/`delegate`). Non-browser engines such as Wasmtime implement the standardized encoding, and engines are retiring the legacy one. exnref runs without flags on Node 24.15 and later, Chrome and Edge 137, Firefox 131 and Safari 18.4; older engines reject guest binaries at compile time. The Node 26, Chromium, Firefox and WebKit tests exercise both features. LLVM 22 still emits legacy by default, so `distro/stdenv/platform.nix` selects exnref explicitly. libc++abi, libunwind and every `setjmp` call site carry the encoding, so changing it means rebuilding the whole package set. musl's `longjmp` only uses `throw`, which both encodings share, and the kernel contains no exception handling. Guest handlers, including `catch (...)` and the cleanups that run destructors, cannot intercept the kernel ending a process image on `exit()` or `execve()`, because those halts are traps.

## Networking

`lowland/machine` provides a virtio-net NIC and a small learning Ethernet switch.
The switch is the primitive: NICs attached to the same switch exchange ordinary
Ethernet frames without involving the guest agent or host TCP/IP endpoint.

`createNetwork()`, also in `lowland/machine`, builds an opinionated IPv4
network on that primitive. `network.attach()` returns a plugin which attaches a
NIC with a static address in `192.0.2.0/24` and adds the kernel argument
`ip=<address>::<gateway>:<netmask>:lowland:eth0:off:<gateway>`. The kernel
(`CONFIG_IP_PNP`) configures `lo`, `eth0`, the default route, the hostname and
`/proc/net/pnp` before it runs `/init`, so networking needs neither the guest
agent nor anything from the image. `ip=` configures one interface, so a
machine takes one attachment. The images link `/etc/resolv.conf` to
`../proc/net/pnp`, where the kernel writes the nameserver. The JavaScript
endpoint implements ARP, IPv4, TCP, UDP, and DNS. TCP connections to addresses
outside the virtual subnet are proxied through the caller's `connectTcp`
adapter, such as `nodeNetwork()` from `lowland/node`, which uses Node's
sockets; without one they are refused, and without `resolveDns` the gateway
answers DNS queries `REFUSED`. The gateway address maps to the host's loopback
address. UDP proxying to arbitrary hosts is intentionally not part of the first
cut.

Each attachment exposes its assigned address and host connection API. Calling
`attach()` on the same `createNetwork()` result for multiple machines joins
their NICs to one switch. Omitting a network attachment starts the machine
without a NIC; network creation and ownership remain with the caller.

## Testing

The distro owns integration tests because kernel smoke tests require the same libc, init, filesystem, and programs that users run.

The installed-disk tests boot a system disk assembled from APKs and test fixtures. A single generic boot initramfs mounts that disk and hands control to its installed `/init`; test programs and support tools arrive through APKs, so even early kernel/libc and browser stress tests exercise package construction and ownership. A test passes or fails by its exit status: on test disks the boot initramfs starts a small PID 1, `vm-test-init`, which runs `/init` as its child, sends its wait status to the host over vsock, and powers the machine off. A small Node runner turns that into distinct results for a test failure (non-zero exit or a fatal signal), a kernel panic, a timeout, and a harness error such as a power-off without a status. The package-manager checks additionally install conflicting userland packages by name from an embedded index, proving dependency and replacement metadata through the target apk implementation.

Consumer tests boot the production root filesystem and exercise the packaged SDK and guest agent through `node:test`. They test the same command, file, device, and lifecycle APIs that applications use. The early boot oracle remains below them so a broken agent cannot hide whether the kernel booted at all.
