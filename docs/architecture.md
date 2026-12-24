# Architecture

This repository builds the userspace and opinionated SDK for WebAssembly Linux. It depends on the kernel host package, but owns the integration boundary: a kernel is only useful once it can boot a real root filesystem and run real programs.

## Package boundary

One npm package, `lowland`, has an entry point per layer.

`lowland/machine` owns the raw kernel-to-JavaScript ABI, Web Worker lifecycle, and virtio transport. `lowland/devices` holds the devices, each built on the same `virtioDevice()` an application can use. The compiled kernel remains sourced from the Linux repository. These layers remain useful without this distro and expose devices as the extension point.

`lowland/guest` owns PID 1 and its host client. `guestAgent()` is a device: it contributes the agent's initramfs and its vsock transport. `bootMachine()` takes ownership of its devices and starts one kernel, and the caller decides when the system is ready.

`agent.init(machine)` opens a session and mounts proc, sysfs and devpts. It links each disk that has a serial at `/dev/disk/by-id/virtio-<serial>`, the name udev would use, so a disk's name does not depend on the order of the devices. The caller mounts disks and shared directories through `guest.mount()`, then calls `guest.enterRoot()` before launching programs. A reboot ends the machine, and its owner can start another one with fresh devices.

Within the package, a layer imports another through its entry file. The virtio transport, `src/virtio`, is a layer beneath the machine and the devices. Helpers that belong to no layer live in `src/internal` and `src/bytes`.

## Userspace

Target packages are built for `wasm32-unknown-linux-musl`; host packages build the toolchain, images, SDK, tests, and applications which embed the machine. The package set should make this distinction explicit without leaking cross-compilation mechanics into each package.

The wasm stdenv keeps the usual single-output derivations; Nix remains the build language and dependency solver for the build itself. It compiles FHS paths into target packages, stages installation under each Nix output, and strips wasm debug data during fixup. Packages become runtime artifacts at the repository boundary: each derivation is converted into a native v3 binary APK (metadata is optional and lives on the derivation's `passthru.apk`) without rewriting its payload. Instead, packaging fails on every remaining Nix store reference so the producing package or standard environment must be corrected. The published `repository` indexes those artifacts for booted guests. Images have one constructor, `mkImage`: it takes derivations, resolves their declared `passthru.apk.depends` by name against the package scope, and asks host apk to install that closure into a conventional FHS tree with a real package database, so build-time and runtime installs use the same packages and solver. Product configuration is layered on top as `files` and `links`, and the tree is encoded as an immutable labeled EROFS image by default; `format = "ext4"` remains available for the later persistent installation path. The APK, repository, and encoding steps behind it are private to the scope. Product disks remain owned by their consumers as `site.rootfs` and `runner.rootfs`, and are booted directly as block devices without a shared initramfs bundle. The guest SDK accepts a block device from its caller and does not publish a system root filesystem of its own.

WebAssembly Linux has no `fork()`, `vfork()`, or `mmap()` family. Programs spawn children through an explicit `clone()` entry point followed by `execve()`, normally exposed as `posix_spawn()`. Ports should replace private allocation or file-reading uses of `mmap()` with the operation they require rather than provide an incomplete mmap emulation.

C++ exceptions and `setjmp`/`longjmp` both use WebAssembly exception handling in its standardized exnref encoding (`try_table`/`throw_ref`), not the legacy one (`try`/`catch`/`delegate`). Non-browser engines such as Wasmtime implement the standardized encoding, and engines are retiring the legacy one. exnref runs without flags on Node 24.15 and later, Chrome and Edge 137, Firefox 131 and Safari 18.4; older engines reject guest binaries at compile time. The Node 24, Chromium, Firefox and WebKit tests exercise both features. LLVM 22 still emits legacy by default, so `distro/stdenv/platform.nix` selects exnref explicitly. libc++abi, libunwind and every `setjmp` call site carry the encoding, so changing it means rebuilding the whole package set. musl's `longjmp` only uses `throw`, which both encodings share, and the kernel contains no exception handling. Guest handlers, including `catch (...)` and the cleanups that run destructors, cannot intercept the kernel ending a process image on `exit()` or `execve()`, because those halts are traps.

## Networking

`lowland/network` provides a small learning Ethernet switch, `ethernetNetwork()`. The switch is the primitive: machines attached to the same one with `networkDevice()` exchange ordinary Ethernet frames without involving the guest agent or a host TCP/IP endpoint.

`ipv4Host()` puts the JavaScript host on a switch. It implements ARP, IPv4, ICMP echo, TCP and UDP, connects to guests, listens for them, and receives the connections they route through it. `dhcpServer()` and `dnsServer()` run on such a host. With `networkDevice(network, { dhcp: true })`, the kernel configures its interface, routes and nameserver over DHCP before PID 1 runs, so an image needs no network tools.

What the outside world looks like is the caller's decision. `httpToFetch()` answers guests' HTTP connections with a fetch handler, and `fetchToHttp()` sends a `Request` to a guest's HTTP server. A machine without a network device has no NIC.

## Testing

The distro owns integration tests because kernel smoke tests require the same libc, init, filesystem, and programs that users run.

Every guest test boots an APK-installed system disk. A single generic boot initramfs mounts that disk and hands control to its installed `/init`; test programs and support tools arrive through APKs, so even early kernel/libc and browser stress tests exercise package construction and ownership. A test passes or fails by its exit status: on test disks the boot initramfs starts a small PID 1, `vm-test-init`, which runs `/init` as its child, sends its wait status to the host over vsock, and powers the machine off. A small Node runner turns that into distinct results for a test failure (non-zero exit or a fatal signal), a kernel panic, a timeout, and a harness error such as a power-off without a status. The package-manager checks additionally install conflicting userland packages by name from an embedded index, proving dependency and replacement metadata through the target apk implementation.

Consumer tests boot the production root filesystem and exercise the packaged SDK and guest agent through `node:test`. They test the same command, file, device, and lifecycle APIs that applications use. The early boot oracle remains below them so a broken agent cannot hide whether the kernel booted at all.
