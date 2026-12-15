# Architecture

This repository builds the userspace and opinionated SDK for WebAssembly Linux. It depends on the kernel host package, but owns the integration boundary: a kernel is only useful once it can boot a real root filesystem and run real programs.

## Package boundary

`lowland/machine`, the machine layer of the `lowland` package published from this repository, owns the raw kernel-to-JavaScript ABI, Web Worker lifecycle, virtio transport, and core devices. The compiled kernel remains sourced from the Linux repository. The layer remains useful without this distro and exposes devices as the extension point.

The guest layer, `lowland/guest`, owns PID 1 and its host client.
`guestAgent()` returns a plugin that also exposes the guest API. Its
`configure(setup)` contributes the initramfs, vsock transport and mount
devices. Virtio serials identify disks regardless of device order. Its
`booted(machine)` waits for PID 1 and prepares the filesystem.

`bootMachine()` awaits the hooks in order before returning the machine.
A rejected hook fails the boot. Configuration runs once, while `booted`
runs after every restart. Plugins can pass `setup.signal` to
`addEventListener` so observers survive reboots and detach on failure or exit.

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

`bootLinux()` composes `bootMachine()` with `guestAgent()`, an entropy device and
the requested plugins. It mounts the bundled image under a temporary writable
overlay. The image includes BusyBox, apk-tools and CA certificates. The agent
lives in an initramfs, so a caller's own root image can contain just one program.

A child can start in a function supplied to `clone()` or run a new executable
through `posix_spawn()`. WebAssembly exposes linear memory to the host and keeps
the active call stack private. This lets a single-threaded parent copy its
memory into a child, while the libc `fork()` and `vfork()` interfaces would also
require resuming the parent's call stack. For porting advice, see
[What runs, and what doesn't](https://docs.low.land/what-runs/).

C++ exceptions and `setjmp`/`longjmp` both use WebAssembly exception handling in its legacy encoding (`try`/`catch`/`delegate`), not the standardized exnref one (`try_table`). The Node 26, Chromium, Firefox and WebKit tests exercise both features. Legacy also runs on older engines that predate exnref (Safari before 18.4, Chrome before 137, Firefox before 131), is what LLVM 22 emits by default, and is what `setjmp` already compiled to before C++ exceptions were enabled. exnref buys nothing functional here. Revisit when LLVM changes its default or an engine we support drops the legacy encoding; switching means rebuilding the whole package set, because libc++abi, libunwind and every `setjmp` call site carry the encoding. Guest handlers, including `catch (...)` and the cleanups that run destructors, cannot intercept the kernel ending a process image on `exit()` or `execve()`, because those halts are traps.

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

The [VM suites](../scripts/test-suites.json) use Node’s test runner. Nix builds
the guest programs, APKs and disks. The JavaScript tests own the boot and
assertions. CI exports the fixtures once and runs each suite with the same
Lowland archive used for release checks. A local run can reuse that export
without Nix. See [VM tests](../contributing.md#vm-tests).

The SDK and packaged Go programs each share a guest across subtests. A fresh
machine is appropriate when testing isolation, startup, failure or shutdown.
The raw boot tests use `bootMachine()` directly. A generic initramfs hands
control to the disk’s `/init`, so these tests can diagnose a kernel or libc
failure even if the agent cannot start.

The remaining installed-disk checks still run under Nix. Their Node runner
watches the console for a pass marker, failure, panic or timeout. These
fixtures often need a writable ext4 disk and a dedicated PID 1.
