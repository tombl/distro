// The guest syscall table (protocol v4): what the bytes on a lane mean.
//
// Each exported function is one syscall the veneer composes, defined once:
// wire encoding, reply decoding, 64-bit argument splitting, and errno
// conversion all live in the definition, so call sites read like strace
// output. A failed syscall throws SystemError; callers that use an errno
// for control flow catch and inspect it — exceptions are the errno channel,
// there is no second calling style.
//
// Wire shape, both directions fully determined (no framing):
//   syscall request: { kind u8 = 1, nr u32, arg_kinds u8[6], arg_values u64[6] }
//                    then in-blob bytes in argument order
//   spawn request:   { kind u8 = 2, len u32 } then { argc u32 } argc x string,
//                    string cwd, { envc u32 } envc x string, { stdio u32[3] }
//                    string terminal  (string = u32 len + bytes)
//   reap request:    { kind u8 = 3, pid u32 }
//   reply:           { ret i64, errno u32 } then, when ret != -1: each
//                    out-blob (full: capacity bytes; ret-sized: min(capacity,
//                    ret) bytes), or the spawn/reap reply body.

import { Bytes, FixedArray, I64LE, Struct, U32LE, U64LE, U8 } from "../bytes/index.ts";
import { AT, NR, O, Stat, stat_size, syscall_names, SystemError, TIOC, Winsize } from "./abi.ts";
import type { GuestSession } from "./conn.ts";

/** Host convention for bulk I/O: syscall data payloads are at most 32 KiB. */
export const CHUNK = 32 * 1024;

// The agent treats a blob length beyond this as stream corruption (it cannot
// cheaply skip the bytes to stay in sync) and ends the session. CHUNK keeps
// real traffic far below it; this constant exists only to state the contract.
const MAX_BLOB = 128 * 1024;

const REQ_SYSCALL = 1;
const REQ_SPAWN = 2;
const REQ_REAP = 3;

const ARG_SCALAR = 0;
const ARG_IN = 1;
const ARG_OUT_FULL = 2;
const ARG_OUT_RET = 3;

class SyscallReq extends Struct({
  kind: U8,
  nr: U32LE,
  arg_kinds: FixedArray(U8, 6),
  arg_values: FixedArray(U64LE, 6),
}) {}

class ReplyHead extends Struct({
  ret: I64LE,
  errno: U32LE,
}) {}

class SpawnReply extends Struct({
  pid: U32LE,
  fds: FixedArray(U32LE, 3),
}) {}

/** An fd owned by the host in the guest's fd table. Closes exactly once no
 *  matter how many paths race to it (stream EOF, cancel, dispose): a second
 *  close could hit an unrelated file that reused the fd number. Every caller
 *  observes the same result; an error is diagnostic because Linux releases
 *  the fd even when close reports a delayed write failure. */
export class GuestFd {
  #close?: Promise<void>;
  readonly session: GuestSession;
  readonly fd: number;

  constructor(session: GuestSession, fd: number) {
    this.session = session;
    this.fd = fd;
  }

  close(): Promise<void> {
    return (this.#close ??= syscall(this.session, NR.close, this.fd).then(() => {}));
  }
}

type Arg =
  | number
  | bigint
  | GuestFd // passed as its fd number
  | { in: Uint8Array; path?: string } // `path` names it in an error
  | { out: number; ret_sized?: boolean };

export async function syscall(
  session: GuestSession,
  nr: number,
  ...args: Arg[]
): Promise<{
  ret: bigint;
  out: Uint8Array[]; // one entry per out arg, in order; empty when ret is -1
}> {
  const request = new Bytes(SyscallReq.size);
  const head = request.alloc(SyscallReq);
  const outs: { capacity: number; ret_sized: boolean }[] = [];

  head.value.kind = REQ_SYSCALL;
  head.value.nr = nr;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (typeof arg === "number" || typeof arg === "bigint") {
      head.value.arg_kinds[i] = ARG_SCALAR;
      head.value.arg_values[i] = BigInt.asUintN(64, BigInt(arg));
    } else if (arg instanceof GuestFd) {
      head.value.arg_kinds[i] = ARG_SCALAR;
      head.value.arg_values[i] = BigInt.asUintN(64, BigInt(arg.fd));
    } else if ("in" in arg) {
      if (arg.in.byteLength > MAX_BLOB) throw new RangeError("in-blob exceeds MAX_BLOB");
      head.value.arg_kinds[i] = ARG_IN;
      head.value.arg_values[i] = BigInt(arg.in.byteLength);
      request.append(arg.in);
    } else {
      if (arg.out > MAX_BLOB) throw new RangeError("out capacity exceeds MAX_BLOB");
      head.value.arg_kinds[i] = arg.ret_sized ? ARG_OUT_RET : ARG_OUT_FULL;
      head.value.arg_values[i] = BigInt(arg.out);
      outs.push({ capacity: arg.out, ret_sized: arg.ret_sized ?? false });
    }
  }

  const { ret, errno, out } = await session.exchange(async (lane) => {
    await lane.write(request.array);
    const reply = new ReplyHead(await lane.read(ReplyHead.size));
    if (reply.ret === -1n) return { ret: reply.ret, errno: reply.errno, out: [] };
    const out: Uint8Array[] = [];
    for (const spec of outs) {
      const length = spec.ret_sized
        ? Math.min(spec.capacity, Math.max(0, Number(reply.ret)))
        : spec.capacity;
      out.push(await lane.read(length));
    }
    return { ret: reply.ret, errno: reply.errno, out };
  });

  if (ret === -1n) {
    const paths = args.flatMap((arg) =>
      typeof arg === "object" && "path" in arg && arg.path !== undefined ? [arg.path] : [],
    );
    throw new SystemError(errno, {
      syscall: syscall_names.get(nr),
      path: paths[0],
      dest: paths[1],
    });
  }
  return { ret, out };
}

// --- the table -------------------------------------------------------------
// Paths are always absolute in this library, so the dirfd of every *at
// syscall is hardcoded to AT_FDCWD.

/** Opens a file for the host alone: a process gets it only through `stdio`. */
export async function openat(
  session: GuestSession,
  path: string,
  flags: number,
  mode: number,
): Promise<GuestFd> {
  const { ret } = await syscall(
    session,
    NR.openat,
    AT.FDCWD,
    path_string(path),
    flags | O.CLOEXEC,
    mode,
  );
  return new GuestFd(session, Number(ret));
}

/** Read up to `capacity` bytes; an empty result is EOF. Blocks (holding its
 *  lane) until data is available, so on pipes this can wait indefinitely. */
export async function read(fd: GuestFd, capacity: number): Promise<Uint8Array> {
  const { out } = await syscall(
    fd.session,
    NR.read,
    fd,
    { out: capacity, ret_sized: true },
    capacity,
  );
  return out[0]!;
}

/** Write `data`, returning the (possibly short) count accepted. Blocks
 *  (holding its lane) while the destination pipe or file is full. */
export async function write(fd: GuestFd, data: Uint8Array): Promise<number> {
  const { ret } = await syscall(fd.session, NR.write, fd, { in: data }, data.byteLength);
  return Number(ret);
}

export async function llseek(fd: GuestFd, offset: bigint, whence: number): Promise<bigint> {
  // sys_llseek(fd, offset_high, offset_low, result, whence): the kernel takes
  // the HIGH word first, unlike ftruncate64 below. Asserted by the
  // integration test's seek/truncate round trips.
  const off = BigInt.asUintN(64, offset);
  const { out } = await syscall(
    fd.session,
    NR.llseek,
    fd,
    off >> 32n,
    off & 0xffffffffn,
    { out: 8 },
    whence,
  );
  return I64LE.get(new DataView(out[0]!.buffer, out[0]!.byteOffset), 0);
}

export async function ftruncate64(fd: GuestFd, length: bigint): Promise<void> {
  // ftruncate64(fd, length) splits its loff_t LOW word first, per the musl
  // wasm32 register pairing.
  const len = BigInt.asUintN(64, length);
  await syscall(fd.session, NR.ftruncate64, fd, len & 0xffffffffn, len >> 32n);
}

export async function fsync(fd: GuestFd): Promise<void> {
  await syscall(fd.session, NR.fsync, fd);
}

/** Read one buffer of dirent64 records; an empty result is the end. */
export async function getdents64(fd: GuestFd, capacity: number): Promise<Uint8Array> {
  const { out } = await syscall(
    fd.session,
    NR.getdents64,
    fd,
    { out: capacity, ret_sized: true },
    capacity,
  );
  return out[0]!;
}

export async function fstatat64(
  session: GuestSession,
  path: string,
  flags: number,
): Promise<InstanceType<typeof Stat>> {
  const { out } = await syscall(
    session,
    NR.fstatat64,
    AT.FDCWD,
    path_string(path),
    { out: stat_size },
    flags,
  );
  return new Stat(out[0]!);
}

export async function mkdirat(session: GuestSession, path: string, mode: number): Promise<void> {
  await syscall(session, NR.mkdirat, AT.FDCWD, path_string(path), mode);
}

export async function unlinkat(session: GuestSession, path: string, flags: number): Promise<void> {
  await syscall(session, NR.unlinkat, AT.FDCWD, path_string(path), flags);
}

export async function renameat(session: GuestSession, from: string, to: string): Promise<void> {
  await syscall(session, NR.renameat, AT.FDCWD, path_string(from), AT.FDCWD, path_string(to));
}

export async function symlinkat(
  session: GuestSession,
  target: string,
  path: string,
): Promise<void> {
  await syscall(session, NR.symlinkat, path_string(target), AT.FDCWD, path_string(path));
}

export async function readlinkat(
  session: GuestSession,
  path: string,
  capacity: number,
): Promise<Uint8Array> {
  const { out } = await syscall(
    session,
    NR.readlinkat,
    AT.FDCWD,
    path_string(path),
    { out: capacity, ret_sized: true },
    capacity,
  );
  return out[0]!;
}

export async function fchmodat(session: GuestSession, path: string, mode: number): Promise<void> {
  await syscall(session, NR.fchmodat, AT.FDCWD, path_string(path), mode, 0);
}

export async function fchownat(
  session: GuestSession,
  path: string,
  uid: number,
  gid: number,
): Promise<void> {
  await syscall(session, NR.fchownat, AT.FDCWD, path_string(path), uid, gid, 0);
}

export async function mount(
  session: GuestSession,
  source: string | null,
  target: string,
  type: string | null,
  flags: number,
  data: string | null,
): Promise<void> {
  await syscall(
    session,
    NR.mount,
    source === null ? 0 : path_string(source),
    path_string(target),
    nullable_c_string(type),
    flags,
    nullable_c_string(data),
  );
}

export async function umount2(session: GuestSession, target: string, flags: number): Promise<void> {
  await syscall(session, NR.umount2, path_string(target), flags);
}

export async function chdir(session: GuestSession, path: string): Promise<void> {
  await syscall(session, NR.chdir, path_string(path));
}

export async function pivot_root(
  session: GuestSession,
  new_root: string,
  put_old: string,
): Promise<void> {
  await syscall(session, NR.pivot_root, path_string(new_root), path_string(put_old));
}

export async function kill(session: GuestSession, pid: number, signal: number): Promise<void> {
  await syscall(session, NR.kill, pid, signal);
}

export async function getpid(session: GuestSession): Promise<number> {
  const { ret } = await syscall(session, NR.getpid);
  return Number(ret);
}

/** The path of a pseudoterminal's other side, once it can be opened: ptsname(3) and unlockpt(3). */
export async function unlock_terminal(fd: GuestFd): Promise<string> {
  await syscall(fd.session, NR.ioctl, fd, TIOC.SPTLCK, { in: new Uint8Array(4) });
  const { out } = await syscall(fd.session, NR.ioctl, fd, TIOC.GPTN, { out: 4 });
  return `/dev/pts/${U32LE.get(new DataView(out[0]!.buffer, out[0]!.byteOffset), 0)}`;
}

/** Resizes a terminal. The kernel sends SIGWINCH to its foreground group. */
export async function set_window_size(fd: GuestFd, rows: number, columns: number): Promise<void> {
  const size = new Bytes(Winsize.size);
  size.alloc(Winsize).value = { ws_row: rows, ws_col: columns, ws_xpixel: 0, ws_ypixel: 0 };
  await syscall(fd.session, NR.ioctl, fd, TIOC.SWINSZ, { in: size.array });
}

/** Ends every read and write in progress on a terminal, and fails later ones. */
export async function hang_up(fd: GuestFd): Promise<void> {
  await syscall(fd.session, NR.ioctl, fd, TIOC.VHANGUP);
}

// --- process lifecycle (the agent's only domain knowledge) -----------------

export interface Spawned {
  pid: number;
  /** The host's ends of the pipes. */
  stdin: GuestFd | null;
  stdout: GuestFd | null;
  stderr: GuestFd | null;
}

/** In `spawn`'s stdio: ask for a pipe, or repeat what the child has by then. */
export const STDIO_PIPE = 0xffff_ffff;
export const STDIO_STDIN = 0;
export const STDIO_STDOUT = 1;

export async function spawn(
  session: GuestSession,
  argv: readonly string[],
  cwd: string,
  env: readonly string[],
  stdio: readonly (GuestFd | number)[],
  terminal: string,
): Promise<Spawned> {
  const payload = new Bytes();
  const write_string = (value: string) => {
    const bytes = new TextEncoder().encode(value);
    payload.alloc(U32LE).value = bytes.byteLength;
    payload.append(bytes);
  };
  payload.alloc(U32LE).value = argv.length;
  for (const arg of argv) write_string(arg);
  write_string(cwd);
  payload.alloc(U32LE).value = env.length;
  for (const entry of env) write_string(entry);
  for (const fd of stdio) payload.alloc(U32LE).value = fd instanceof GuestFd ? fd.fd : fd;
  write_string(terminal);

  const request = new Bytes();
  request.alloc(U8).value = REQ_SPAWN;
  request.alloc(U32LE).value = payload.length;
  request.append(payload.array);

  // The errno throw happens outside exchange(): an exception inside it means
  // a wire violation and poisons the session.
  const result = await session.exchange(async (lane) => {
    await lane.write(request.array);
    const reply = new ReplyHead(await lane.read(ReplyHead.size));
    if (reply.ret === -1n) return { errno: reply.errno };
    const body = new SpawnReply(await lane.read(SpawnReply.size));
    return { body: { pid: body.pid, fds: [...body.fds] } };
  });
  if (!result.body) {
    // The agent can't tell a bad working directory from a bad program.
    const { errno } = result;
    const directory = await openat(session, cwd, O.PATH | O.DIRECTORY | O.CLOEXEC, 0).catch(
      (error: unknown) => {
        throw error instanceof SystemError
          ? new SystemError(error.errno, { syscall: "chdir", path: cwd })
          : error;
      },
    );
    await directory.close();
    throw new SystemError(errno, { syscall: "spawn", path: argv[0] });
  }
  const [stdin, stdout, stderr] = result.body.fds.map((fd) =>
    fd === STDIO_PIPE ? null : new GuestFd(session, fd),
  );
  return { pid: result.body.pid, stdin: stdin!, stdout: stdout!, stderr: stderr! };
}

/** Blocking waitpid in the guest; returns the raw wait status. Every spawn
 *  must be reaped exactly once or the agent's process table leaks. */
export async function reap(session: GuestSession, pid: number): Promise<number> {
  const request = new Bytes();
  request.alloc(U8).value = REQ_REAP;
  request.alloc(U32LE).value = pid;

  const result = await session.exchange(async (lane) => {
    await lane.write(request.array);
    const reply = new ReplyHead(await lane.read(ReplyHead.size));
    if (reply.ret === -1n) return { errno: reply.errno };
    const body = await lane.read(4);
    return { status: U32LE.get(new DataView(body.buffer, body.byteOffset), 0) };
  });
  if (result.status === undefined) throw new SystemError(result.errno, { syscall: "wait" });
  return result.status;
}

// A path argument: UTF-8 bytes plus a trailing NUL, passed as an in-blob.
// The agent rejects nothing here — an embedded NUL simply truncates the path
// the kernel sees, and the resulting ENOENT is a fine answer to a nonsense
// input on a personal system.
function c_string(value: string): { in: Uint8Array } {
  return { in: new TextEncoder().encode(value + "\0") };
}

function path_string(value: string): { in: Uint8Array; path: string } {
  return { ...c_string(value), path: value };
}

function nullable_c_string(value: string | null): number | { in: Uint8Array } {
  return value === null ? 0 : c_string(value);
}
