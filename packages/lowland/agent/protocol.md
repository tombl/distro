# Guest agent protocol, version 4

The guest agent is a dumb syscall executor. It knows nothing about paths,
stat layouts, directories, or flags — every operation-specific decision
lives in the host library (`packages/lowland`), which composes injected
syscalls. Process lifecycle (`spawn`/`reap`) is the only domain knowledge
the agent owns, because it is the process's parent and must be.

This file is the frozen contract between `agent.c` and the host library.
Both sides implement it exactly; neither side extends it unilaterally. All
integers are little-endian; there is no alignment padding.

## Transport

Two vsock ports, both handshaking with 8 bytes
`{ magic u32 = 0x584e4c54, version u16 = 4, reserved u16 = 0 }` sent by the
host and echoed verbatim by the agent (the echo doubles as the readiness
signal).

- **Session, port 1024.** One connection, opened first and pinned for the
  session's lifetime. It carries no requests: it exists because a session
  needs a death signal that cannot be stuck behind a blocked syscall. The
  agent parks the session process reading it; EOF — or any payload byte,
  which means the two sides disagree — exits that process, atomically closing
  every lane and session-owned fd. Its keeper then SIGKILLs and reaps every
  remaining descendant before PID 1 returns to `accept()`, so a fresh host can
  attach during development without inheriting resources from the abandoned
  session.
- **Lanes, port 1025.** Up to 64 connections. The host opens them on demand
  and pools them; the agent creates one worker thread as each lane connects.
  A lane carries strictly serial request/reply exchanges: the host writes one
  request and reads its complete reply before reusing the lane. Concurrency is
  the number of lanes in flight; a blocking syscall occupies only its own lane.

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

**Spawn (kind 2):** `{ len u32 }` then a `len`-byte payload
`{ argc u32 } argc × string, string cwd, { envc u32 } envc × string,
{ stdio u32[3] }, string terminal` where string = `{ len u32, bytes }`, no NUL, len ≤ 4096;
argc 1..256, envc ≤ 256, each env entry contains '='. The length prefix exists
so an unparseable payload is already consumed and can get an `EINVAL` reply
without desyncing the lane.

`stdio` is what the child has on fds 0, 1 and 2: a descriptor of the session,
or 0xffffffff for a new pipe. They are put in place in that order, so 1 for
stderr is the child's own stdout. If `terminal` isn't empty, the child leads a
new session and first opens that path on fd 0, which makes it the controlling
terminal, so 0 for all three puts them on it. The agent creates `O_CLOEXEC` pipes, searches
the supplied `PATH`, `posix_spawn`s the child with `addchdir_np(cwd)`, and
tracks it in a fixed table (16 entries; `EAGAIN` when full — the host's process
cap makes this unreachable). Every signal
has its default action in the child, as the agent ignores some. Success reply body: `{ pid u32, fds u32[3] }`,
where `fds` are the host's ends of the pipes and 0xffffffff for the rest. From
here stdio is plain injected `read`/`write`/`close` on those fds and signals
are plain injected `kill`.

**Reap (kind 3):** `{ pid u32 }`. Blocking `waitpid`; frees the table
entry; success reply body `{ status u32 }` (raw wait status — the host owns
the WIFEXITED bit math). The host reaps every spawn exactly once, including
on the abort path. Reaping an untracked pid is `ECHILD` from the kernel.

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
signal constants, wait-status bit math, and the byte layouts of
`struct stat64` and `struct dirent64` for wasm32-musl. Each entry carries
the C expression it mirrors so `packages/lowland/agent/gen-abi-check.ts` can
emit a `_Static_assert` per entry; that file is compiled (never run) with
the guest toolchain, turning any drift into a build failure. Per-syscall
semantics (argument shapes, 64-bit splitting, which argument is the path)
live once each in `packages/lowland/src/guest/syscalls.ts`.

## PID 1

The kernel runs the agent as `/init` from an initramfs that holds only that file.
PID 1 ignores SIGPIPE, mounts devtmpfs on `/dev`, holds fds 0 to 2 open on
`/dev/null` if the kernel gave it no console, brings up the loopback interface
and listens on the session port. The host mounts everything else, and keeps
`/proc` mounted for its `realPath`, which goes through `/proc/self/fd/N`.

PID 1 serves one session at a time. Each runs in a child subreaper which owns the
lane listener, lane threads, spawned children, and every injected fd. That
process polls the silent session connection and the lane listener, creating a
detached worker for each accepted lane. Session death exits the entire process,
so blocked lane threads cannot delay teardown. Its parent is a per-session
keeper, itself a subreaper, which inherits every surviving descendant whatever
process group or session it moved to. The keeper kills them all, and PID 1
accepts the next session once the keeper exits.

SIGUSR2 and SIGUSR1 (BusyBox `poweroff` and `halt`) power the machine off, and
SIGTERM (`reboot`) reboots it. Each runs BusyBox init's shutdown sequence: SIGTERM
to every process, up to 3 s for them to exit, SIGKILL, `sync`, unmount every
mount in reverse order (remounting read-only whatever stays busy, and always
`/`), then `reboot(2)`. PID 1 stays single-threaded: it blocks the signals it
handles and waits for them only inside `ppoll`, so none arrive between a check
and a blocking call.
