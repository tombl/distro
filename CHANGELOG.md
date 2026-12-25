# Changelog

## [Unreleased]

### Added

- `lowland/machine` runs an SMP Linux kernel compiled to WebAssembly and
  exposes extensible machine lifecycle and virtio block, console, filesystem,
  network, vsock, and entropy device APIs.
- `lowland/guest` provides a bootable guest SDK with process execution and
  streaming I/O, filesystem and mount operations, and a clean `shutdown()` and
  `reboot()`.
- Node and browser virtio-fs adapters share host directories with guests,
  including backend-enforced read-only mounts and support for OPFS and the
  browser File System Access API.
- Virtual Ethernet and an opinionated host IPv4 stack connect multiple guests
  and provide TCP, UDP, DNS, HTTP/Fetch adapters, and access to host TCP
  services through configurable connectors.
- Browser block devices can be served from filesystem workers, allowing
  persistent OPFS-backed disks without keeping storage I/O on the main thread.
- The Node runner boots a tested interactive userland and supports repeatable
  read-write and read-only host directory shares.
- Multi-process workloads support `posix_spawn()`, private user memory, and
  kernel-backed POSIX named semaphores without relying on `fork()` or `mmap()`.
- Programs can share in-memory files with `memfd_create()` and seal them. They
  use them with `read()` and `write()`, as there is no `mmap()`.

### Changed

- **Breaking:** guest binaries use the standardized exnref encoding of
  WebAssembly exception handling instead of the legacy one, so browsers need
  Chrome and Edge 137, Firefox 131 or Safari 18.4 or later, and Node needs
  24.15 or later.
- Updated the WebAssembly architecture port to Linux 7.1 and moved immutable
  system images from SquashFS to EROFS.
- One published package, `lowland`, holds the kernel, the machine and the guest
  client.
- **Breaking:** the machine API no longer exposes its virtio layer. Custom
  devices built on `VirtioController`, `VirtioDriver`, `VirtioDeviceOptions`,
  `VirtqueueHandler`, and the `Virtqueue*` types are no longer supported, and
  `DeviceTreeNode` and `MachineSetup.deviceTree` are removed. Devices are typed
  as the opaque `Device`, and `VsockDevice.close()` is removed because the
  machine owns device lifetime. `BlockDeviceStorage` is renamed `BlockStorage`.
- **Breaking:** the guest agent boots from an initramfs instead of a disk.
  `bootMachine()` no longer waits for it: `agent.init(machine)` does, and
  resolves to the `Guest` that has `exec`, `run`, `fs` and `mount`. The
  application mounts the root and enters it with `guest.enterRoot()`; the agent
  no longer looks for a disk labeled `LOWLAND_ROOT` or starts its `/init`.
  Commands start in `/` instead of `/tmp`.
- **Breaking:** the plugin provider key `getMachinePlugin` is renamed
  `machinePlugin`.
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
  word the host sets once a device has finished with guest memory, and an irq
  the host then raises. The kernel waits for it before reusing that memory. The
  kernel and `lowland` must be updated together.
- Machines with many disks boot and power off faster. With 100 extra disks,
  booting takes about 1.7 s instead of 3.6 s, and powering off 0.2 s instead of
  2.2 s.

### Fixed

- Made machine shutdown, virtio reset, in-flight queue handling, and device
  cleanup safe and deterministic.
- Fixed SMP synchronization and stale shared-memory views during cross-worker
  process and virtio handoffs.
- Preserved console input supplied during early boot and made console ownership
  transfers and resets reliable.
- A block storage call that throws or rejects fails only its request, which
  the guest sees as EIO, instead of stopping the machine.
- Fixed a process hanging when one of its threads crashed, such as by
  overflowing the call stack, while others were waiting. A crash in any thread
  now kills the whole process with `SIGSEGV`.
- A program that computes without system calls no longer holds up starting other
  programs, connections from the host, `ps`, `top` or reads of `/proc/cpuinfo`
  while another CPU is free.
- `clone3()` fails with `ENOSYS` instead of stopping the machine.
- When memory runs out, a program that hasn't collected a killed child no longer
  waits for ever.
