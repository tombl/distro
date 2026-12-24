# Architecture

This repository builds the userspace and opinionated SDK for WebAssembly Linux. It depends on the kernel host package, but owns the integration boundary: a kernel is only useful once it can boot a real root filesystem and run real programs.

## Package boundary

`lowland/machine`, the machine layer of the `lowland` package published from this repository, owns the raw kernel-to-JavaScript ABI, Web Worker lifecycle, and virtio transport. `lowland/devices` holds the devices Lowland ships, each built on the same `virtioDevice()` an application can use. The compiled kernel remains sourced from the Linux repository. The layer remains useful without this distro and exposes devices as the extension point.

The guest layer, `lowland/guest`, owns PID 1 and its host client.
`guestAgent()` contributes the agent initramfs and vsock transport to
the machine's devices. `bootMachine()` takes ownership of those devices
and starts one kernel. The caller decides when the system is ready.

`agent.init(machine)` opens a session and mounts proc, sysfs and devpts. It
links each disk that has a serial at `/dev/disk/by-id/virtio-<serial>`, the
name udev would use. There is no hotplug, so nothing runs afterwards.
The caller mounts disks and shared directories through `guest.mount()`,
then calls `guest.enterRoot()` before launching programs. A reboot ends
the machine. Its owner can start another one with fresh devices.

Within the package, a layer imports another through its entry file, so what
one layer needs of another is listed in one place. Names there marked
`@internal` are shared inside the package and left out of its types. Helpers
that belong to no layer live in `src/internal`. The virtio transport,
`src/virtio`, is a layer of its own beneath the machine and the devices. A
bundle with only a device in it then holds no kernel. `lowland/machine`
publishes it.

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

The CLI mounts a read-only image beneath a temporary writable overlay.
The bundled image contains BusyBox, apk-tools and CA certificates. The
agent lives in an initramfs, so an application's root can be minimal.

A child can start in a function supplied to `clone()` or run a new executable
through `posix_spawn()`. WebAssembly exposes linear memory to the host and keeps
the active call stack private. This lets a single-threaded parent copy its
memory into a child, while the libc `fork()` and `vfork()` interfaces would also
require resuming the parent's call stack. For porting advice, see
[Limits and security](limits.md#programs).

C++ exceptions and `setjmp`/`longjmp` both use WebAssembly exception handling in its standardized exnref encoding (`try_table`/`throw_ref`), not the legacy one (`try`/`catch`/`delegate`). Non-browser engines such as Wasmtime implement the standardized encoding, and engines are retiring the legacy one. exnref runs without flags on Node 24.15 and later, Chrome and Edge 137, Firefox 131 and Safari 18.4; older engines reject guest binaries at compile time. The Node 26, Chromium, Firefox and WebKit tests exercise both features. LLVM 23 still emits legacy by default for other targets; our fork selects exnref for `wasm32-unknown-linux-musl`. libc++abi, libunwind and every `setjmp` call site carry the encoding, so changing it means rebuilding the whole package set. musl's `longjmp` only uses `throw`, which both encodings share, and the kernel contains no exception handling. Guest handlers, including `catch (...)` and the cleanups that run destructors, cannot intercept the kernel ending a process image on `exit()` or `execve()`, because those halts are traps.

## Networking

The learning switch in `lowland/network` exchanges Ethernet frames through
`addPort`. The virtio NIC in `lowland/devices` and the JavaScript IP hosts
use that same interface. Each sender supplies a port lifetime signal, so
closing a port ends its peer sessions and releases its DHCP leases. The
caller owns the switch and services. Each machine owns its NICs.

An IPv4 host has one address and resolves on-link peers with ARP. An IPv6
host uses neighbour discovery, and can announce itself as the router, so that
guests configure themselves. Both share the same TCP and UDP. A host can
listen for TCP, bind UDP ports and open connections. DHCP and DNS are
ordinary UDP services. Forwarders can proxy other traffic sent through the
host, including unbound local ports. Node adapters use real TCP and UDP
sockets. The HTTP adapters translate between HTTP/1 streams and Fetch in
either direction.

`networkDevice(lan, { dhcp: true })` adds `ip=dhcp`. Linux configures one
responding interface and writes DNS information to `/proc/net/pnp` before
`/init`. No guest agent is involved. The [networking recipes](recipes/networking.md)
cover private LANs, Node forwarding and browser HTTP.

## Testing

The VM suites use Node’s test runner. The tests build the guest programs, APKs
and disks they need from recipes, the first time they run, and keep them in
`~/.cache/lowland/build`. See [Building and running](https://github.com/tombl/distro/blob/main/contributing.md#building-and-running).

The SDK and packaged Go programs each share a guest across subtests. A fresh
machine is appropriate when testing isolation, startup, failure or shutdown.
The raw boot tests use `bootMachine()` directly. A generic initramfs hands
control to the disk’s `/init`, so these tests can diagnose a kernel or libc
failure even if the agent cannot start.

The remaining installed-disk checks still run under Nix. A small PID 1,
`vm-test-init`, runs the disk's `/init` as its child, sends its wait status to
the host over vsock and powers the machine off. The Node runner turns that into
distinct results for a test failure, a kernel panic, a timeout and a harness
error such as a power-off without a status. These fixtures often need a
writable ext4 disk.
