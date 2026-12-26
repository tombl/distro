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
- `lowland build` and `lowland/build` build files, directories and disk images
  from descriptions in JavaScript. Commands run in Lowland machines, and
  finished results are cached by content.
- Multi-process workloads support `posix_spawn()`, private user memory, and
  kernel-backed POSIX named semaphores without relying on `fork()` or `mmap()`.
- Programs can share in-memory files with `memfd_create()` and seal them. They
  use them with `read()` and `write()`, as there is no `mmap()`.
- Programs can wait for files to change with inotify, as GNU `tail -f` and
  file watchers do. Changes the host makes in a shared folder raise no events.
- A guest booted with `ip=dhcp` gets its address and gateway by DHCP before init
  starts.
- `ps`, `top`, `getrusage()` and `/proc/PID/status` show how much memory each
  process has.
- Guests can ping the gateway of a `createNetwork()` network.
- The kernel keeps the programs it has compiled, so running one again skips
  reading and compiling it. `/sys/module/chunk/parameters` has the limits.
- Programs can run code that they were not linked with: `tmap()` from
  `<sys/tmap.h>` maps a WebAssembly module from a file or from memory onto
  slots of the function table, which every thread of the process shares.
- Programs can use shared libraries and `dlopen()`. Link a library with
  `-shared` and a program with `-pie`; it then needs the `musl-loader` package,
  and `libcxx` if it is written in C++. Programs are still static by default.

### Changed

- **Breaking:** the kernel starts a program from its function table instead of
  an exported `_start`, so guest binaries must be rebuilt. An older one fails
  to exec with `ENOEXEC`. low.land has the new packages at a new address, so an
  installed system keeps working and keeps the packages it has. To move it, run
  `sed -i s,/apk/,/apk/2/, /etc/apk/repositories`, `apk update` and
  `apk upgrade --no-self-upgrade`, and reload the page.
- **Breaking:** guest binaries use the standardized exnref encoding of
  WebAssembly exception handling instead of the legacy one, so browsers need
  Chrome and Edge 137, Firefox 131 or Safari 27.0 or later, and Node needs
  24.15 or later. Lowland does not need `Symbol.dispose` or
  `Symbol.asyncDispose`.
- Updated the WebAssembly architecture port to Linux 7.1 and moved immutable
  system images from SquashFS to EROFS.
- The kernel is about 10% smaller to download, because it no longer ships code
  that nothing uses.
- Programs are compiled with Clang 23.1.8, and guests have BusyBox 1.38.0 and
  OpenSSL 3.5.10.
- Programs start faster, because they no longer zero memory that is new and
  reads as zero anyway.
- One published package, `lowland`, holds the kernel, the machine and the guest
  client.
- **Breaking:** `virtioDevice()` replaces `VirtioController` and
  `VirtioDeviceOptions` for custom devices, with a new `VirtioDriver`. Drivers
  work on the guest's own memory, and a guest reset waits for them.
  `DeviceTreeNode` and `MachineSetup.deviceTree` are removed, and so is
  `VsockDevice.close()`, because the machine owns device lifetime.
  `BlockDeviceStorage` is renamed `BlockStorage`.
- **Breaking:** a device is a plain record, and `device.closed` is now
  `device.virtio.closed`.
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
  word the host sets once a device has finished with guest memory, and the
  kernel waits for it before reusing that memory. The kernel and
  `lowland` must be updated together.

### Fixed

- Clang in a guest can replace a program while it is running.
- Made machine shutdown, virtio reset, in-flight queue handling, and device
  cleanup safe and deterministic.
- Fixed SMP synchronization and stale shared-memory views during cross-worker
  process and virtio handoffs.
- Preserved console input supplied during early boot and made console ownership
  transfers and resets reliable.
- A block storage call that throws or rejects fails only its request, which
  the guest sees as EIO, instead of stopping the machine.
- Fixed an I/O error when a guest program such as `truncate` opens a file in a
  `NodeFS` share that an NFS client of the host has cached.
- Fixed `timed out connecting to guest vsock port 1025` when a guest's programs
  keep every CPU busy for more than 5 seconds. Once a guest has answered,
  `connect()` on its vsock device has no deadline unless you pass `timeoutMs`.
- Fixed `Invalid argument` when a guest starts a program from a `NodeFS` share.
- `guest.exec` no longer looks successful when a program cannot start on a
  machine without a console. The first failure gave a process with a garbage
  id, and using it failed with `EBADF`.
- A guest that sends faster than the host reads no longer has to send most of
  its data again, and its TCP keepalives are answered.
- A lost TCP segment is sent again, so connections no longer hang when a guest
  is too busy to accept them or drops a frame.
- HTTP between the host and guests handles headers with bytes outside ASCII,
  paths that start with `//`, and a `Host` with a port. An empty POST or PUT to
  a guest has a `Content-Length`.
- Safari before 27.3 no longer crashes the page when a program grows its memory
  while its threads end.
- Fixed images losing the modes their `files` asked for: 0600 came out 0644,
  and a setuid mode failed the build. A directory in `files` now merges into
  one that a package installed, instead of landing inside it under its store
  name, and a source that is a symlink is followed.
- Fixed packages in an image being pinned to the version it was built with, so
  that `apk upgrade` in a booted guest never upgraded them.
- Rust programs with several threads can start a child with a changed `PATH`,
  as another user, or with a `pre_exec` closure. All three failed with "Not
  supported".
- A boot no longer fails for the life of the page after the kernel or the guest
  agent failed to download once.
- `shm_open()` no longer fails with `ENOENT`: guests now have `/dev/shm`.
- A signal handler declared without its parameter, as in `void handler()`, runs
  instead of killing the program with `SIGSEGV`.
- Bash reports a redirection that it cannot expand, instead of crashing.
- An overlay can rename a directory that comes from its image.
- Fixed a process hanging when one of its threads crashed, such as by
  overflowing the call stack, while others were waiting. A crash in any thread
  now kills the whole process with `SIGSEGV`.
- A signal that a program does not handle ends it, even in a loop that makes no
  system calls. Such a loop holds up others on its CPU, connections from the
  host, `ps`, `top`, `sync` and `poweroff` for about 20 ms at a time, instead of
  until it ends.
- `ulimit -t` and `top` count all the CPU time of a program that computes without
  system calls.
- `clone3()` fails with `ENOSYS` instead of stopping the machine.
- When memory runs out, a program that hasn't collected a killed child no longer
  waits for ever.
- A guest's clock is right from the start of its boot, instead of behind by about
  as long as the boot took, and catches up after the host slept.
- A tmpfs has a size limit: half of memory, or what `size=` asks for. A guest
  that fills it gets `No space left on device` instead of having its programs
  killed, and `df` shows it.
- Reading a sparse file on a tmpfs no longer uses memory for its holes.
- Programs can read and write files that they open with `O_DIRECT`, also on a
  tmpfs. Reads and writes failed with `Bad address`, and a tmpfs refused to open
  them.
