import { Stat } from "./abi.ts";
import type { GuestSession } from "./conn.ts";
/** Host convention for bulk I/O: syscall data payloads are at most 32 KiB. */
export declare const CHUNK: number;
/** An fd owned by the host in the guest's fd table. Closes exactly once no
 *  matter how many paths race to it (stream EOF, cancel, dispose): a second
 *  close could hit an unrelated file that reused the fd number. Every caller
 *  observes the same result; an error is diagnostic because Linux releases
 *  the fd even when close reports a delayed write failure. */
export declare class GuestFd implements AsyncDisposable {
    #private;
    readonly session: GuestSession;
    readonly fd: number;
    constructor(session: GuestSession, fd: number);
    close(): Promise<void>;
    [Symbol.asyncDispose](): Promise<void>;
}
export declare function openat(session: GuestSession, path: string, flags: number, mode: number): Promise<GuestFd>;
/** Read up to `capacity` bytes; an empty result is EOF. Blocks (holding its
 *  lane) until data is available, so on pipes this can wait indefinitely. */
export declare function read(fd: GuestFd, capacity: number): Promise<Uint8Array>;
/** Write `data`, returning the (possibly short) count accepted. Blocks
 *  (holding its lane) while the destination pipe or file is full. */
export declare function write(fd: GuestFd, data: Uint8Array): Promise<number>;
export declare function llseek(fd: GuestFd, offset: bigint, whence: number): Promise<bigint>;
export declare function ftruncate64(fd: GuestFd, length: bigint): Promise<void>;
export declare function fsync(fd: GuestFd): Promise<void>;
/** Read one buffer of dirent64 records; an empty result is the end. */
export declare function getdents64(fd: GuestFd, capacity: number): Promise<Uint8Array>;
export declare function fstatat64(session: GuestSession, path: string, flags: number): Promise<InstanceType<typeof Stat>>;
export declare function mkdirat(session: GuestSession, path: string, mode: number): Promise<void>;
export declare function unlinkat(session: GuestSession, path: string, flags: number): Promise<void>;
export declare function renameat(session: GuestSession, from: string, to: string): Promise<void>;
export declare function symlinkat(session: GuestSession, target: string, path: string): Promise<void>;
export declare function readlinkat(session: GuestSession, path: string, capacity: number): Promise<Uint8Array>;
export declare function fchmodat(session: GuestSession, path: string, mode: number): Promise<void>;
export declare function fchownat(session: GuestSession, path: string, uid: number, gid: number): Promise<void>;
export declare function mount(session: GuestSession, source: string | null, target: string, type: string | null, flags: number, data: string | null): Promise<void>;
export declare function umount2(session: GuestSession, target: string, flags: number): Promise<void>;
export declare function kill(session: GuestSession, pid: number, signal: number): Promise<void>;
export declare function getpid(session: GuestSession): Promise<number>;
export interface Spawned {
    pid: number;
    stdin: GuestFd;
    stdout: GuestFd;
    stderr: GuestFd;
}
export declare function spawn(session: GuestSession, argv: readonly string[], cwd: string, env: readonly string[]): Promise<Spawned>;
/** Blocking waitpid in the guest; returns the raw wait status. Every spawn
 *  must be reaped exactly once or the agent's process table leaks. */
export declare function reap(session: GuestSession, pid: number): Promise<number>;
