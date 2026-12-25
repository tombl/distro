import { type Type } from "../bytes/index.ts";
/** A scalar constant that mirrors the C integer expression `c`. */
export interface ScalarCheck {
    c: string;
    value: number;
}
/** One field of a struct: mirrors `offsetof(type, c)` and (when `size` is
 *  non-null) `sizeof(((type*)0)->c)`. */
export interface FieldCheck {
    c: string;
    offset: number;
    size: number | null;
}
/** A struct layout that mirrors the C `type`. `sizeof` is asserted only when
 *  non-null (musl structs with trailing flexible/fixed arrays skip it). */
export interface StructCheck {
    c: string;
    sizeof: number | null;
    fields: FieldCheck[];
}
/** A boolean C expression that must evaluate true at compile time. Used for
 *  the wait-status macros, which are asserted by evaluating on sample inputs. */
export interface ExprCheck {
    name: string;
    expr: string;
}
/** asm-generic syscall numbers, e.g. `NR.openat === 56`. */
export declare const NR: {
    umount2: number;
    mount: number;
    openat: number;
    close: number;
    read: number;
    write: number;
    llseek: number;
    fstatat64: number;
    ftruncate64: number;
    fsync: number;
    getdents64: number;
    mkdirat: number;
    unlinkat: number;
    renameat: number;
    symlinkat: number;
    readlinkat: number;
    fchmodat: number;
    fchownat: number;
    kill: number;
    getpid: number;
};
/** Open flags, e.g. `O.CLOEXEC`. */
export declare const O: {
    RDONLY: number;
    WRONLY: number;
    RDWR: number;
    CREAT: number;
    EXCL: number;
    TRUNC: number;
    APPEND: number;
    NONBLOCK: number;
    DIRECTORY: number;
    CLOEXEC: number;
    PATH: number;
};
/** *at() flags, e.g. `AT.FDCWD === -100`. */
export declare const AT: {
    FDCWD: number;
    SYMLINK_NOFOLLOW: number;
    REMOVEDIR: number;
};
/** Linux mount flags accepted by {@link Guest.mount}. */
export declare const MountFlags: {
    RDONLY: number;
    BIND: number;
    REC: number;
};
/** Linux unmount flags accepted by {@link Guest.unmount}. */
export declare const UnmountFlags: {
    FORCE: number;
    DETACH: number;
};
/** File-type bits: `(mode & S_IF.MT) === S_IF.DIR`, etc. */
export declare const S_IF: {
    MT: number;
    REG: number;
    DIR: number;
    LNK: number;
};
/** Directory-entry type bytes, e.g. `DT.DIR === 4`. */
export declare const DT: {
    REG: number;
    DIR: number;
    LNK: number;
};
/** Errno numbers, e.g. `E.NOENT === 2` (E2BIG is `E["2BIG"]`). */
export declare const E: {
    PERM: number;
    NOENT: number;
    SRCH: number;
    INTR: number;
    IO: number;
    "2BIG": number;
    BADF: number;
    AGAIN: number;
    NOMEM: number;
    ACCES: number;
    BUSY: number;
    EXIST: number;
    XDEV: number;
    NOTDIR: number;
    ISDIR: number;
    INVAL: number;
    NOSPC: number;
    ROFS: number;
    PIPE: number;
    NAMETOOLONG: number;
    NOSYS: number;
    NOTEMPTY: number;
    LOOP: number;
    PROTO: number;
    OVERFLOW: number;
    CONNRESET: number;
    ALREADY: number;
};
/** Signal numbers, e.g. `SIG.TERM === 15`. */
export declare const SIG: {
    HUP: number;
    INT: number;
    QUIT: number;
    KILL: number;
    USR1: number;
    USR2: number;
    TERM: number;
};
/**
 * A guest syscall failed. Carries the errno code.
 *
 * @example Handle a missing file
 * ```ts
 * try {
 *   await guest.fs.readTextFile("/tmp/missing");
 * } catch (error) {
 *   if (error instanceof SystemError && error.code === "ENOENT") {
 *     console.log("no such file");
 *   } else {
 *     throw error;
 *   }
 * }
 * ```
 */
export declare class SystemError extends Error {
    readonly code?: `E${keyof typeof E}`;
    constructor(errno: number);
}
/** The wire contract was violated (truncated reply, bad handshake echo, a
 *  malformed kernel structure). Always poisons the session: both endpoints
 *  ship together, so a violation means corruption, not incompatibility. */
export declare class ProtocolError extends Error {
    constructor(message: string);
}
/** Byte layout of `struct stat64` as written by fstatat64. */
export declare const Stat: (new (view: ArrayBufferView) => {
    st_dev: bigint;
    st_ino: bigint;
    st_mode: number;
    st_nlink: number;
    st_uid: number;
    st_gid: number;
    st_rdev: bigint;
    __pad1: bigint;
    st_size: bigint;
    st_blksize: number;
    __pad2: number;
    st_blocks: bigint;
    st_atime: number;
    st_atime_nsec: number;
    st_mtime: number;
    st_mtime_nsec: number;
    st_ctime: number;
    st_ctime_nsec: number;
    __unused4: number;
    __unused5: number;
}) & Type<{
    st_dev: bigint;
    st_ino: bigint;
    st_mode: number;
    st_nlink: number;
    st_uid: number;
    st_gid: number;
    st_rdev: bigint;
    __pad1: bigint;
    st_size: bigint;
    st_blksize: number;
    __pad2: number;
    st_blocks: bigint;
    st_atime: number;
    st_atime_nsec: number;
    st_mtime: number;
    st_mtime_nsec: number;
    st_ctime: number;
    st_ctime_nsec: number;
    __unused4: number;
    __unused5: number;
}>;
/** `sizeof(struct stat64)` on wasm32. */
export declare const stat_size: number;
/** Header of a `linux_dirent64` record (fields before the flexible d_name). */
export declare const Dirent: (new (view: ArrayBufferView) => {
    d_ino: bigint;
    d_off: bigint;
    d_reclen: number;
    d_type: number;
}) & Type<{
    d_ino: bigint;
    d_off: bigint;
    d_reclen: number;
    d_type: number;
}>;
export declare function WIFEXITED(status: number): boolean;
export declare function WEXITSTATUS(status: number): number;
export declare function WIFSIGNALED(status: number): boolean;
export declare function WTERMSIG(status: number): number;
/** Walk a getdents64 buffer, yielding each entry's name and d_type, skipping
 *  "." and "..". Throws {@link ProtocolError} on a malformed record. */
export declare function parse_dirents(buf: Uint8Array): {
    name: string;
    dtype: number;
}[];
/** The complete build-time check schema. gen-abi-check.ts emits one
 *  `_Static_assert` per scalar, per struct field, per struct sizeof, and per
 *  wait expression. */
export declare const abi_checks: {
    includes: string[];
    scalars: ScalarCheck[];
    structs: StructCheck[];
    exprs: ExprCheck[];
};
