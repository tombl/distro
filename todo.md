# Roadmap

- Add framebuffer and input support with guest-visible integration tests; add
  DRM only when its userspace memory requirements are supportable.
- Add outbound UDP to the networking layer.
- Revisit x86 execution and guest Node.

## Validation suites

- Re-enable known-failing LTP tests as kernel gaps are fixed: `getcwd01`
  (`TFAIL`), `lseek11` (`TCONF`), `brk01`, `clock_gettime01`, `getrandom01`,
  and `nice05` (watchdog hang).
- Make kselftest suites reject TAP skips and textual `FAIL` results.

## Test infrastructure

- Make basic-init's clone-job-control test fail rather than falling back to
  `SIGSTOP`.
- Exercise virtio console resize end-to-end in the PTY check.
- Return guest address suffixes to the pool instead of imposing a 253-spawn
  cap.

## Platform constraints

- Measure host memory retained after shutdown across runtimes. In Node 26 on
  Linux, 8,192 sequential launches of `/bin/true` in one guest levelled off
  below 700 MiB RSS, but the process still held 521 MiB after shutdown.
- Make wasm cancellation distinguish a completed cancellation-point syscall
  from one still blocked, so cancellation cannot discard side effects such as
  an acquired semaphore token.

## Package follow-ups

- Complete static `libmagic.pc` metadata for consumers.
- Complete static `libjq.pc` metadata for consumers.
- Add a libc spawn file action that atomically closes all descriptors except an
  explicit keep set, eliminating Python's subprocess/multiprocessing
  `/proc/self/fd` snapshot race.
- Add a build-time store-path scanner for guest slices using
  `allowedReferences = [ ]`, with separate host and guest derivations.
- Fix System V IPC on wasm. The defconfig currently omits `CONFIG_SYSVIPC`.
  Enabling it builds the generic implementation, but `shmget` traps in
  `ipcget()`. Once fixed, restore util-linux's IPC tools and VM coverage.

## Deferred toolchain distribution

- Package the SDK shell's compilers, sysroots, dependency ports, build-system
  configuration and guest runner together for distribution outside Nix.
- Turn the standalone SDK into a relocatable toolchain. Remove absolute Nix
  store references, make launchers and private shared libraries resolve paths
  relative to the SDK root, reduce the installed LLVM tools, and validate the
  extracted SDK in an environment without Nix. Prefer static host tools where
  practical, while allowing rustc's codegen and proc-macro loading to use
  SDK-private shared libraries.
