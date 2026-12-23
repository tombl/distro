# Guest agent protocol

The host library in `packages/lowland/src/guest` issues Linux syscalls and
builds the file actions for `posix_spawn`. The guest agent implements those
two requests, runs as PID 1, and cleans up when a session ends. This wire
format is private to a release. The agent and host library ship together
and must be updated together. Integers are little-endian without padding.

## Transport

On both vsock ports the host sends the eight ASCII bytes `lowland\n`.
The agent echoes them when ready. The greeting identifies the service.
There is no version negotiation.

- **Session, port 1024.** Open this connection first. After the greeting
  the agent sends its epoll descriptor as a u32. The host uses that
  descriptor in `epoll_ctl` requests on the lanes. For each ready descriptor
  the agent sends a 12-byte record `{ events u32, token u64 }` on the
  session connection. Records may cross vsock packet boundaries.
  The host sends no more data here. EOF or unexpected input ends the session
  even when all syscall lanes are blocked.
- **Lanes, port 1025.** Each connection gets one worker thread. If the agent
  cannot start it, the lane closes before the greeting and the session stays
  alive. The host writes one request and reads its full reply before reusing
  a lane. It opens lanes on demand so a blocked syscall can always be
  unblocked by another call. Each idle lane also keeps a JavaScript worker
  alive. The host keeps one for serial work and caches up to seven more for
  120 ms each to handle bursts.

Because a lane is serial, there is no framing: no lengths (except spawn's,
below), no request ids, no reply demultiplexing. Every message's size is
computable from what came before it.

## Requests

Each request starts with a kind byte, and every reply starts with the
uniform head `{ ret i64, errno u32 }` — `ret` sign-extended from the
guest's 32-bit long, `errno` nonzero only when `ret` is -1, in which case
nothing follows the head.

**Syscall (kind 1):** `{ nr u32, arg_kinds u8[6], arg_values u64[6] }` then
in-blob bytes in argument order. Arg kinds: 0 scalar (`value` truncated to
the guest's unsigned long), 1 in-blob (`value` is a byte length; the agent
reads that many bytes and passes a pointer), 2 out-blob-full (`value` is a
capacity; a zeroed buffer is passed and the whole buffer follows the reply
head), 3 out-blob-ret-sized (as 2, but only `min(capacity, ret)` bytes
follow — for `read`, `getdents64`, ...). The agent executes via libc
`syscall(nr, a0..a5)`, always six arguments, unused ones scalar 0. 64-bit
arguments on this ILP32 target are split host-side (the syscall table in
`packages/lowland/src/guest/syscalls.ts` owns the hi/lo order per syscall).

**Spawn (kind 2):** `posix_spawn`, serialized. `{ len u32 }` then a
`len`-byte payload: a command, `{ flags u32 }`, `{ count u32 }`, and `count`
file actions.

- A *command* is `{ argc u32 } argc × string, string cwd, { envc u32 } envc ×
  string`, where string = `{ len u32, bytes }`, no NUL, len ≤ 4096; argc
  1..256, envc ≤ 256, each env entry contains '='.
- *Flags*: 1 is `POSIX_SPAWN_SETSID`, so the process leads a new session; 2
  is `POSIX_SPAWN_SETSIGDEF` for every signal, so it does not inherit the
  agent's ignored `SIGPIPE`. Other bits are `EINVAL`.
- *File actions*, at most 64, each `{ op u32 }` and its operands:
  - op 1, `dup2`: `{ fd u32, newfd u32 }`;
  - op 2, `open`: `{ newfd u32, oflag u32, mode u32, string path }`;
  - op 3, `close`: `{ fd u32 }`.

The process changes to `cwd`, then runs the file actions in order, so a
relative `open` path names what a shell redirection would. Descriptors are
numbers in the session process's table. Every descriptor the host holds there
is close-on-exec, and `dup2` clears that flag on `newfd`, so the process
inherits exactly what its file actions put in place. The file actions run
once, and then the same child searches the request's `PATH` for an `argv[0]`
without a slash, as `execvpe` does: an entry that fails with `ENOENT` or
`ENOTDIR` moves on to the next, so a script whose interpreter is missing does
not end the search, and finding nothing is `EACCES` if any entry was, else
`ENOENT`. A malformed action list is `EINVAL` wherever it goes wrong. A
`dup2` or `close` of a negative descriptor fails the spawn with `EBADF`, and
a bad descriptor or path at run time with the errno the action failed with,
both indistinguishable from the `exec`'s own errors. The process starts with
an empty signal mask. Success reply body: `{ pid u32 }`. From here stdio is
plain injected `read`/`write`/`close` on the host's descriptors, and signals
and waiting are plain injected syscalls (below).

The host makes what the actions name:

- a pipe with `pipe2(O_CLOEXEC)`, passing the process's end by `dup2` and
  closing it once the spawn returns;
- a terminal with `openat("/dev/ptmx", O_RDWR | O_NOCTTY | O_CLOEXEC)`,
  `ioctl(TIOCSPTLCK)` to unlock it, `ioctl(TIOCGPTN)` for its number `N`,
  and `ioctl(TIOCSWINSZ)` to size it. The process spawns with `setsid` and
  opens `/dev/pts/N` on fd 0, then duplicates it onto 1 and 2: a session
  leader that opens a terminal without `O_NOCTTY` gets it as its controlling
  terminal. The host resizes with `TIOCSWINSZ` on the master, and once the
  master reads `EIO` every holder of the subsidiary has closed it;
- `/dev/null` with an `open` action, and a file it already holds open with
  `dup2`.

## Process I/O

The host sets `O_NONBLOCK` on its pipe ends and PTY masters. A read or write
that returns `EAGAIN` registers interest with `EPOLLONESHOT` and retries on
readiness. Each event carries a registration token so a delayed event
cannot wake a new file that happens to have the same descriptor number.
A cancelled operation finishes before the host closes the descriptor.

## Children

The session process blocks `SIGCHLD` in every thread before it accepts a
lane, so a child's exit stays pending instead of being discarded by the
default action. The host reads it from a nonblocking `signalfd4` of
`SIGCHLD`, which it may watch with `epoll`, and collects children with
`waitid`: `P_ALL` with `WEXITED | WNOHANG | WNOWAIT` to find one that has
exited without consuming it, then `P_PID` with `WEXITED` to consume it. The
session is a subreaper, so descendants that commands orphan are its children
too, and the host waits for those as well. `pidfd_open` and
`pidfd_send_signal` name a child without racing pid reuse.

## Validation

The host validates nothing and the agent replies errno (usually `EINVAL`)
to anything well-formed but unacceptable; both ends ship together, so there
is exactly one validator. The agent ends a lane only when the byte stream
itself cannot be trusted: unknown request kind, or a blob/payload length
beyond its cap (128 KiB per blob, 4 MiB for spawn) that it cannot cheaply
skip. The host treats any lane violation — including a short reply — as
fatal to the whole session.

## ABI ownership

`packages/lowland/src/guest/abi.ts` is the single schema for every guest ABI
fact the host uses: syscall numbers, `O_*`/`AT_*`/`S_IF*`/`DT_*`/errno/
signal/`waitid`/`epoll` constants and the byte layouts of
`struct stat64`, `struct dirent64`, `siginfo_t` and `struct epoll_event` for
wasm32-musl. Each entry carries
the C expression it mirrors so `packages/lowland/agent/gen-abi-check.ts` can
emit a `_Static_assert` per entry; that file is compiled (never run) with
the guest toolchain, turning any drift into a build failure. Per-syscall
semantics (argument shapes, 64-bit splitting, which argument is the path)
live once each in `packages/lowland/src/guest/syscalls.ts`.

## PID 1

The kernel runs the agent as `/init` from its initramfs, a newc archive
holding only that file. PID 1 ignores SIGPIPE, mounts devtmpfs on `/dev`,
holds fds 0–2 open on `/dev/null` when the kernel gave it no console, and
listens on the session port. That is all the C does at boot: the host mounts
`/proc`, `/sys`, and everything else, and keeps `/proc` mounted for its
`realPath` and `FsFile.stat`, which go through `/proc/self/fd/N`.

PID 1 serves one session at a time. Each accepted session runs in a child
subreaper which owns the lane listener, lane threads, spawned children, and
every injected fd. The session thread polls the connection, lane listener
and epoll descriptor together. It drains up to 64 events at a time with
a zero-timeout `epoll_wait`. While a batch is waiting for vsock credit,
the thread still accepts new lanes and watches for disconnects. It resumes
draining epoll once the entire batch has been sent.

Session death exits the entire process, so blocked lane threads
cannot delay teardown. That process's parent is a per-session keeper, itself a
subreaper, which inherits every surviving descendant whatever process group or
session it moved to. Every process but PID 1 and the keeper belongs to the
session, so the keeper SIGKILLs with `kill(-1)` until none remain, and PID 1
accepts the next session once the keeper exits. A session killed by a signal
is not PID 1's failure.

SIGUSR2 and SIGUSR1 (BusyBox `poweroff` and `halt`) power the machine off,
and SIGTERM (`reboot`) ends the machine with a reboot exit. Each runs BusyBox init's shutdown sequence:
SIGTERM to every process, up to 3 s for them to exit, SIGKILL, `sync`,
unmount every mount in reverse `/proc/self/mounts` order (remounting
read-only whatever stays busy, and always `/`), then `reboot(2)`. PID 1
stays single-threaded: it blocks the signals it handles and waits for them
only inside `ppoll`, so none arrive between a check and a blocking call.
