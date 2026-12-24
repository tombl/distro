# Changelog

## [Unreleased]

### Added

- `lowland/machine` runs an SMP Linux kernel compiled to WebAssembly and
  exposes its lifecycle.
- `lowland/devices` holds the block, console, filesystem, network, vsock and
  entropy devices, and the storage behind disks. `lowland` still exports them.
- `virtioDevice()` from `lowland/machine` builds a device from its queues, and
  is what every device in `lowland/devices` is built on. Its buffers are the
  guest's own memory. `RxQueue` holds the receive buffers a guest posts.
- `natNetwork()` from `lowland/node` gives machines the host's network: DHCP,
  DNS, and TCP and UDP through the host's sockets.
- `lowland/guest` provides a bootable guest SDK with process execution and
  streaming I/O, and filesystem and mount operations. `guestAgent()` boots the
  agent as an initramfs and realizes a mount table, `mounts`, like fstab:
  disks and shared filesystems mounted `rw`, `ro`, or beneath a temporary
  writable overlay, with the entry at `/` as the root. A missing `type` is
  tried from the kernel's filesystems. `boot` replaces the default boot with
  your own calls, and `init` starts a program in the new root whose exit
  powers the machine off.
- The guest agent links each disk that has a `serial` at
  `/dev/disk/by-id/virtio-<serial>`, so its name in the guest no longer depends
  on the order of `devices`. A machine whose disks share a serial does not boot.
- The guest agent links `/dev/fd`, `/dev/stdin`, `/dev/stdout` and
  `/dev/stderr`, which some programs open by name.
- `lowland/image` provides the canonical system image as the root of a mount
  table with `rootImage()`: a read-only EROFS root with BusyBox, apk-tools and
  CA certificates beneath a writable overlay, set up for the published apk
  repository. `rootImage(source)` and `bootLinux({ image: source })` accept
  the same disk and shared filesystem sources. The guest kernel identifies
  custom disk filesystems at boot.
- `diskStorage(source, { writable })` from `lowland/machine` opens a path, URL,
  `FileHandle`, bytes, `Blob`, `Response` or `BlockStorage` as block storage,
  rejecting only HTML error pages and partial sectors.
- `buildImage()` from `lowland/image/build` builds custom images in Node from
  apk packages, host files and symlinks, in a builder machine shipped with the
  package. Images are compressed with deflate by default, and `compression`
  selects `lzma` or `none`.
- `lowland` exports `Linux`, one API that boots a machine and runs
  commands in Node and in browsers: `bootMachine()` and `guestAgent()`
  composed, with the bundled root by default, an optional `image` and extra
  `mounts`. It exposes `linux.machine` and `linux.guest`. Its command
  line runs a command in a fresh machine with `npx lowland run`, mounting host
  directories and disk images read-write, read-only or beneath an overlay
  (`-v src:dst[:rw|:ro|:O]`, with `--image` for the root), setting the
  working directory (`-w`), CPUs and host networking, and giving interactive
  commands a guest terminal (`-t`). `npx lowland image` assembles a root
  from APKs and files with `buildImage()`.
- `npx lowland build ./system.ts` builds an artifact exported by a module.
  Select a named export with a second argument and write the result with
  `-o`. The command shares its executor and content cache format with
  `lowland/build`. Use `--shell on-error` to inspect a failed build in place.
  Finished builds of Lowland's own packages come from https://cache.low.land
  unless you pass `--no-cache`.
- With a root, the guest agent's default boot mounts a tmpfs at `/run` and
  `/tmp` unless the mount table has entries there.
- `guest.spawn(argv, { terminal })` runs a process on a guest pseudoterminal as
  a session leader with job control, and `resize()` changes the terminal's
  size. `{ stdio }` connects its standard input, output and error to pipes,
  `/dev/null`, standard output (`2>&1`), or guest files.
- A guest whose boot fails makes `bootMachine()` reject with a
  `GuestBootError` that names the step, carries the system call's error as its
  `cause`, and holds the end of the kernel log, instead of panicking the
  kernel. An ext4 image whose journal needs recovery fails to mount from
  read-only storage in the kernel's own words.
- `Linux` and `GuestAgent` provide `shutdown()` and `reboot()`. PID 1 stops
  processes, syncs and unmounts filesystems before shutting down. `Machine`
  has `close()`, which pulls the plug, and `exited`. A process has `close()`
  too, which kills it. `await using` calls either as the scope ends.
  A guest reboot normally starts a new kernel on the same devices and runs
  the `booted` hooks again. Set `reboot: "exit"` to end the machine instead.
- `guest.run(argv, { input })` feeds a command its input. Commands run in `/`
  by default, `CommandStatus.code` is `null` for a signal, and `exitCode()`
  gives a shell's exit status. Guest syscalls and shared filesystems throw one
  `SystemError`.
- The vsock device accepts guest-initiated connections: `listen(port,
  handler)` serves a host port for as long as the handler runs.
- The kernel counts the memory of programs. `free`, `top` and `getrusage()`
  show it, cgroup `memory.max` and `ulimit -d` bound it, and a machine that
  runs out kills its largest program. `bootMachine({ memory })` sets how much
  the kernel and all programs share.
- The kernel mounts EROFS images compressed with deflate, LZMA or LZ4, and
  `mkImage` compresses EROFS images with deflate by default.
- The toolchain supports C++ exceptions, so btop builds. `buildGoModule`
  uses the SDK’s Go module ports for `linux/wasm`. Set `env.CGO_ENABLED = 1;`
  for static cgo. The APK repository adds age, Caddy, fzf, restic, shfmt,
  socat and yq.
- `nix develop github:tombl/distro#sdk` gives a shell whose compilers, CMake
  and Meson target the guest, and `nix flake init -t github:tombl/distro#port`
  starts a downstream project with a package, an image and a boot script.
- `ptrace()` requests after `PTRACE_TRACEME` or `PTRACE_ATTACH` work instead
  of killing the tracer, and `<linux/ptrace.h>` builds in userspace.
- musl defines syscall numbers 451–471 and provides `swapon()`, `swapoff()`,
  and `pthread_getattr_np()` on the main thread.
- The [manual](docs/README.md) opens beside the shell at https://low.land.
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

### Changed

- **Breaking:** guest binaries use the standardized exnref encoding of
  WebAssembly exception handling instead of the legacy one, so browsers need
  Chrome and Edge 137, Firefox 131 or Safari 18.4 or later, and Node needs
  24.15 or later.
- Updated the WebAssembly architecture port to Linux 7.1 and moved immutable
  system images from SquashFS to EROFS.
- **Breaking:** Lowland is one npm package, `lowland`, with an entry point
  per layer, instead of the `@lowland/kernel`, `@lowland/guest` and
  `@lowland/image` placeholders. `@lowland/kernel` is `lowland/machine`, which
  also exports the plugin API from `@lowland/kernel/plugin`. `@lowland/guest`
  is `lowland/guest`, with `NodeFS` in `lowland/node` and `BrowserFS` in
  `lowland/browser`. `@lowland/image` is `lowland/image` and
  `lowland/image/build`. The binary-data helpers are internal source.
  `bootLinux()` boots the bundled image by default. Pass `image` to boot
  your own, or compose `lowland/machine` and `lowland/guest` directly to
  omit the bundled image from the build.
- **Breaking:** networks are virtual hardware in `lowland/machine`.
  `createNetwork()`, `hostFetchNetwork()`, `guestFetchHandler()` and their
  types move there from `lowland/guest`. `network.attach()` takes no guest
  agent: its attachment adds the NIC and the kernel argument `ip=`, and the
  kernel configures `lo`, `eth0`, the default route, the hostname and the
  nameserver before `/init` runs, so a network needs neither the agent nor
  `ifconfig` and `route` in the image. A machine takes one network
  attachment. `connectTcp` and `resolveDns` are optional: without them the
  network refuses outbound connections and answers DNS queries `REFUSED`.
  `nodeNetwork()` from `lowland/node` reaches the host's network, and the
  canonical images' `/etc/resolv.conf` links to `/proc/net/pnp`.
  `lowland run --network host` is `--network nat`.
- **Breaking:** the devices and disk storage move from `lowland/machine` to
  `lowland/devices`.
- **Breaking:** custom devices built on `VirtioController`, `VirtioDeviceOptions`
  and `VirtqueueHandler` move to `virtioDevice()`. `DeviceTreeNode` and
  `MachineSetup.deviceTree` are removed, and so is `VsockDevice.close()`,
  because the machine owns device lifetime. `BlockDeviceStorage` is renamed
  `BlockStorage`.
- **Breaking:** a block device's `serial` may hold only
  `[0-9A-Za-z#+.:=@_-]`, at most 20 characters.
- Plugins implement `configure(setup)` and optionally `booted(machine)` directly.
  Use `setup.signal` to release listeners when a machine ends or setup fails.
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
  `lowland/machine` must be updated together.

- **Breaking:** `/bin/sh` in images is BusyBox ash instead of hush, as on
  Alpine, so scripts get `set -u` and `set -e` behaves as POSIX requires.
- Published packages require Node 24.20 or later on 24.x, or 26.7 or later.
  Earlier releases' `Duplex.toWeb()` never ends a half-closed peer's stream,
  or throws when the converted stream closes, which breaks guest TCP and
  image builds.
- Virtio-fs reads each directory once per handle, writes replies straight
  into guest memory, and forgets or renames only the affected subtree.
  `NodeFS` no longer syncs on every `close()`; `fsync()` still syncs.
- Virtio devices read and write guest memory in place, without copying.
- Node kernel threads no longer load undici to receive their first message.
- A missing system disk fails the boot at once instead of after 11 seconds of
  polling.
- `lowland/guest` rejects an `agent.cpio` that is not a newc archive, such
  as a dev server's HTML fallback page, with an error naming the URL, and
  retries a failed load.

### Fixed

- Report `ENOEXEC` in the CLI and `SystemError.code` when Linux rejects a
  program's executable format.
- Made machine shutdown, virtio reset, in-flight queue handling, and device
  cleanup safe and deterministic.
- Fixed SMP synchronization and stale shared-memory views during cross-worker
  process and virtio handoffs.
- Preserved console input supplied during early boot and made console ownership
  transfers and resets reliable.
- A block storage call that throws or rejects fails only its request, which
  the guest sees as EIO, instead of stopping the machine.
- Fixed an I/O error on the first open of a file in a shared directory that an
  NFS client had just written, when the NFS server itself runs the machine.
- Fixed `ADB integrity error`s when an apk package was rebuilt: the
  repository publishes content-addressed package files.
- Fixed `timed out connecting to guest vsock port 1025` ending long builds. A
  guest whose programs compute on every CPU can take longer than 5 seconds to
  answer. Once a guest has answered, `connect()` on its vsock device has no
  deadline unless you pass `timeoutMs`. It still rejects when the guest refuses
  the connection or the machine ends.
- Fixed device interrupts, and with them the host's connections, waiting for a
  program that computes on one CPU while other CPUs are idle.
- Fixed processes without a console receiving each other's standard
  descriptors, which made `exec()` of a missing program resolve instead of
  rejecting with `ENOENT`.
- Fixed outbound TCP sessions aborting on every close: each direction now
  half-closes, and the session signal aborts only on reset.
- Fixed TCP connections stalling or timing out after packet loss. The host
  retransmits unacknowledged SYN, SYN-ACK, data and FIN segments, answers
  repeated SYN-ACKs and checks for lost receive window updates.
- Fixed BrowserFS losing nodes when namespace operations overlap, and losing
  writes to a file that a rename was moving.
- Fixed Ctrl-C being lost when it was pressed just as a shell started a
  command: the command kept running, and Bash could also exit.
- Fixed `copy_from_user()` and `copy_to_user()` copying nothing when a range
  ran off the end of process memory, which hung writes and failed reads that
  should have been short.
- Fixed `sigsuspend()`, `ppoll()` and `pselect()` leaving their temporary
  signal mask installed after a handler ran.
- Fixed signal handlers that leave through `siglongjmp()` or a C++ `throw`
  overrunning the kernel stack, and kept guest exception handlers from
  catching `exit()` and `exec()`.
- Fixed `clone()` without `CLONE_VM` failing with `EOPNOTSUPP` while another
  process read the caller's `/proc` entries.
- Fixed `clone()` without `CLONE_VM` sometimes failing with `EOPNOTSUPP` on
  several CPUs straight after `pthread_join()`, or after a `CLONE_VFORK` child
  exited or exec'd.
- Fixed reads of the end of some files in compressed images failing with
  `EUCLEAN` and "too much compressed data". Images already built are fine.
- Fixed `times()`, `getrusage()` and `/proc/stat` counting all CPU time as
  system time, and `ITIMER_VIRTUAL` never expiring.
- Fixed a process hanging when one of its threads crashed, such as by
  overflowing the call stack, while others were waiting. A crash in any thread
  now kills the whole process with `SIGSEGV`.
- Fixed futexes in separate address spaces waking each other's waiters when
  they shared an address.
- Fixed HTTPS `wget` exiting with status 139 after a successful download.
- Fixed `jq` running out of memory on files past about 10 MB, and `qjs` past
  about 50 MB.
- Fixed programs running out of memory while growing a large buffer.
  `realloc()` extends it where it is when the memory after it is free, instead
  of copying it each time.
- In WebKit, closing a machine soon after it started could keep up to 4 GiB of
  the page's address space for as long as the page was open.
- Fixed writes through unbuffered `FILE` streams failing with `EINVAL` on
  files such as `/proc/<pid>/oom_score_adj`.
- Fixed `SIZE_MAX` and the other pointer-sized limits having `int`'s type
  instead of `long`'s.
- Fixed image files losing their requested modes: `files` with 0600 came out
  0644, and setuid modes failed the build.
- Fixed a tmpfs file truncated up from empty allocating all of its pages at
  once: it grows sparsely, and tmpfs supports `fallocate()`.
