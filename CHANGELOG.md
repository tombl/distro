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
  finished results are cached by content. Those that our CI has built come from
  https://cache.low.land, and `--push` shares results through a bucket.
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
- Programs can open files with `O_DIRECT`, on disks and on a tmpfs, as databases
  and `dd iflag=direct` do. The data still goes through the page cache.
- A tmpfs supports file leases, finds and punches holes in sparse files, and has
  `chattr`'s immutable and append-only files.
- A machine can have about 500 disks. It stopped at about 120.

### Changed

- **Breaking:** guest binaries use the standardized exnref encoding of
  WebAssembly exception handling instead of the legacy one, so browsers need
  Chrome and Edge 137, Firefox 131 or Safari 27.0 or later, and Node needs
  24.15 or later. Lowland does not need `Symbol.dispose` or
  `Symbol.asyncDispose`.
- Updated the WebAssembly architecture port to Linux 7.1 and moved immutable
  system images from SquashFS to EROFS.
- The kernel is about 25% smaller to download. It no longer ships code that
  nothing uses, and is compiled for size.
- Programs are compiled with Clang 23.1.8, and guests have BusyBox 1.38.0 and
  OpenSSL 3.5.10.
- One published package, `lowland`, holds the kernel, the machine and the guest
  client.
- **Breaking:** plugins are gone. A `Device` is a plain record of virtio
  hardware, kernel arguments and initramfs archives, and `bootMachine()` takes
  `devices` instead of `plugins`. `initcpio` is now `initramfs`, a list, and
  `bootConsole()` is now the `bootConsole` option. The caller's own `args` and
  `initramfs` come after those of the devices, so they win.
- **Breaking:** `machine.exited` replaces `machine.closed`. It never rejects and
  says how the machine ended, as do `guest.shutdown()` and `guest.reboot()`.
  `machine.close()` returns a promise, so `using` becomes `await using`. It no
  longer waits for devices: wait for `device.virtio.closed` before using a
  disk's storage again.
- **Breaking:** the devices moved from `lowland/machine` to `lowland/devices`,
  and `device.closed` to `device.virtio.closed`.
- **Breaking:** `virtioDevice()` replaces `VirtioController` and
  `VirtioDeviceOptions` for custom devices, with a new `VirtioDriver`. Drivers
  work on the guest's own memory, and a guest reset waits for them.
  `DeviceTreeNode` and `MachineSetup.deviceTree` are removed, and so is
  `VsockDevice.close()`, because the machine owns device lifetime.
  `BlockDeviceStorage` is renamed `BlockStorage`.
- `bootMachine()` takes a `signal`, which stops a boot or the running machine,
  and a `kernel` URL.
- **Breaking:** the guest agent boots from an initramfs instead of a disk.
  `bootMachine()` no longer waits for it: `agent.init(machine)` does, and
  resolves to the `Guest` that has `exec`, `run`, `fs` and `mount`. The
  application mounts the root and enters it with `guest.enterRoot()`; the agent
  no longer looks for a disk labeled `LOWLAND_ROOT` or starts its `/init`.
  Commands start in `/` instead of `/tmp`.
- **Breaking:** `resolveDns` in `createNetwork()` is now a `DnsResolver`. It
  takes a name and a record type and returns records, such as
  `[{ type: "A", data: "192.0.2.7" }]`, instead of a list of addresses. It
  returns `undefined` for a name that does not exist, and throws only when the
  lookup failed. Node's `resolve4` needs a wrapper, which the documentation of
  `createNetwork()` shows.
- A guest's connections to port 53 of its gateway reach the network's DNS
  server instead of `connectTcp`.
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
- `new NodeFS()` throws when the directory doesn't exist. It used to end the
  process with an unhandled rejection.
- Fixed `timed out connecting to guest vsock port 1025` when a guest's programs
  keep every CPU busy for more than 5 seconds. Once a guest has answered,
  `connect()` on its vsock device has no deadline unless you pass `timeoutMs`.
- Fixed `Invalid argument` when a guest starts a program from a `NodeFS` share.
- A rename in a `BrowserFS` share no longer loses files when the disk fills, the
  page closes or part of the source cannot be removed. On a disk that ignores
  case, a rename that only changes case fails instead of deleting the file.
- Unmounting a file system that was mounted without a source no longer makes the
  kernel print a warning.
- `guest.fs.remove("link/", { recursive: true })` removes the symlink. It
  emptied the directory that the link points to, and then failed.
- Two hard links to one file in a `NodeFS` share have the same inode number in the
  guest. Copying one onto the other, as with `guest.fs.copyFile`, emptied both.
- Overlapping reads of a vsock connection each get their own bytes, in order,
  instead of taking each other's.
- Aborting `guest.exec` or `guest.run` before the process has started keeps it
  from starting. It ran anyway, and while eight others were running, the call
  went on waiting for one of them to end.
- `guest.fs.writeFile` with a stream fails when the machine or the session ends,
  and cancels the stream. It waited for data that the stream might never have.
- Aborting `guest.run` works while it waits for a background process that has the
  command's output open.
- Reading `FsFile.readable` with a BYOB reader ends at the end of the file instead
  of waiting forever.
- `abort()` on the writer of a TCP connection resets it at once, also while the
  guest has no room for a write.
- Writing to the `stdin` of a process after `close()` fails. The data was dropped,
  and a stream piped there went on forever.
- `guest.exec` no longer looks successful when a program cannot start on a
  machine without a console. The first failure gave a process with a garbage
  id, and using it failed with `EBADF`.
- A guest that sends faster than the host reads no longer has to send most of
  its data again, and its TCP keepalives are answered.
- `hostFetchNetwork()` accepts HTTP/1.0 requests without a `Host`, such as
  HAProxy's health checks, instead of answering 400.
- A lost TCP segment is sent again, so connections no longer hang when a guest
  is too busy to accept them or drops a frame.
- Looking up a name that does not exist fails at once in a guest, instead of
  after 5 seconds. Guests can also look up other records than IPv4 addresses,
  and get answers over TCP that are too long for UDP.
- HTTP between the host and guests handles headers with bytes outside ASCII,
  paths that start with `//`, and a `Host` with a port. An empty POST or PUT to
  a guest has a `Content-Length`.
- Safari before 27.3 no longer crashes the page when a program grows its memory
  while its threads end.
- Safari no longer hangs a guest or the whole page when a guest's thread sleeps
  in the middle of its own garbage collection. On iOS 27.0, a page no longer
  runs out of memory after a few loads.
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
- Setting `SO_ZEROCOPY` on a socket fails with `EOPNOTSUPP`, so programs that
  want it send the usual way. It used to succeed, and then sending with
  `MSG_ZEROCOPY` failed.
- Fixed a process hanging when one of its threads crashed, such as by
  overflowing the call stack, while others were waiting. A crash in any thread
  now kills the whole process with `SIGSEGV`.
- A program that computes without system calls no longer holds up starting other
  programs, connections from the host, `ps`, `top` or reads of `/proc/cpuinfo`
  while another CPU is free.
- `clone3()` fails with `ENOSYS` instead of stopping the machine.
- When memory runs out, a program that hasn't collected a killed child no longer
  waits for ever.
- A guest's clock is right from the start of its boot, instead of behind by about
  as long as the boot took, and catches up after the host slept.
- A tmpfs has a size limit: half of memory, or what `size=` asks for. A guest
  that fills it gets `No space left on device` instead of having its programs
  killed, and `df` shows it.
- Reading a sparse file on a tmpfs no longer uses memory for its holes.
- Closing a process, or cancelling its output, right after starting it no longer
  lets a read that was still on its way hit another file with the same number.
  Its output could be the contents of a file opened next, or later calls to the
  guest waited forever.
