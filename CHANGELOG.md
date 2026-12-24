# Changelog

## [Unreleased]

### Added

- `lowland/machine` runs an SMP Linux kernel compiled to WebAssembly.
  `lowland/devices` holds its block, console, filesystem, network, vsock and
  entropy devices, and `virtioDevice()` builds your own.
- `lowland/guest` provides a guest agent with process execution, streaming
  I/O, terminals, and filesystem and mount operations. `shutdown()` and
  `reboot()` stop processes and unmount filesystems first.
- Disks with a `serial` appear in the guest at
  `/dev/disk/by-id/virtio-<serial>`, whatever order they are attached in.
- Node and browser virtio-fs adapters share host directories with guests,
  including backend-enforced read-only mounts and support for OPFS and the
  browser File System Access API.
- `lowland/network` connects guests with virtual Ethernet, and gives them a
  JavaScript IPv4 host with TCP, UDP, DHCP, DNS and HTTP/Fetch adapters.
- Browser block devices can be served from filesystem workers, allowing
  persistent OPFS-backed disks without keeping storage I/O on the main thread.
- The Node runner boots a tested interactive userland and supports repeatable
  read-write and read-only host directory shares.
- Multi-process workloads support `posix_spawn()`, private user memory, and
  kernel-backed POSIX named semaphores without relying on `fork()` or `mmap()`.

### Changed

- **Breaking:** the kernel starts a program from its function table instead of
  an exported `_start`, so guest binaries must be rebuilt. An older one fails
  to exec with `ENOEXEC`.
- **Breaking:** guest binaries use the standardized exnref encoding of
  WebAssembly exception handling instead of the legacy one, so browsers need
  Chrome and Edge 137, Firefox 131 or Safari 18.4 or later, and Node needs
  24.15 or later.
- Updated the WebAssembly architecture port to Linux 7.1 and moved immutable
  system images from SquashFS to EROFS.
- **Breaking:** Lowland is one npm package, `lowland`, instead of
  `@lowland/kernel` and `@lowland/guest`. It has entry points for the machine,
  devices, guest, network, Node and browser.
- **Breaking:** `bootMachine()` takes `devices` instead of plugins, and starts
  one kernel. `guestAgent()` is a device whose `init(machine)` connects to the
  guest. The caller mounts the root filesystem and enters it, so filesystem
  labels no longer matter.
- **Breaking:** a machine's network is hardware. `networkDevice()` attaches it
  to an `ethernetNetwork()`, and the kernel configures it over DHCP.
  `ipv4Host()` replaces `createNetwork()`.
- Virtio-net no longer drops frames for a guest that has fallen behind. Past a
  small backlog, a unicast `EthernetPort.send()` waits until the guest accepts
  the frame, so awaiting senders are throttled to the guest's pace. Floods
  never wait for a stalled port.
- Console input is read from its stream only as the guest consumes it.
- Block devices hand storage the guest's memory directly instead of copies,
  offer `VIRTIO_BLK_F_SEG_MAX` so requests carry up to 128 segments, process
  independent requests concurrently, and move each request in as few storage
  calls as possible, using the new optional `BlockStorage.readv()` and
  `writev()` when present. A flush waits for every earlier write. Storage
  must not touch the arrays it was given after its call settles.
- **Breaking (kernel ABI):** the `virtio.reset` import takes the address of a
  word the host sets once a device has finished with guest memory, and the
  kernel waits for it before reusing that memory. The kernel and `lowland`
  must be updated together.

### Fixed

- Made machine shutdown, virtio reset, in-flight queue handling, and device
  cleanup safe and deterministic.
- Fixed SMP synchronization and stale shared-memory views during cross-worker
  process and virtio handoffs.
- Preserved console input supplied during early boot and made console ownership
  transfers and resets reliable.
- A block storage call that throws or rejects fails only its request, which
  the guest sees as EIO, instead of stopping the machine.
