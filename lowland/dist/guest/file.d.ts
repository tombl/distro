import { Stat } from "./abi.ts";
import { type GuestFd } from "./syscalls.ts";
/** Metadata about a file, as returned by `guest.fs.stat` and friends. */
export interface FileInfo {
    readonly isFile: boolean;
    readonly isDirectory: boolean;
    readonly isSymlink: boolean;
    /** Size in bytes. */
    readonly size: number;
    readonly mtime: Date | null;
    readonly atime: Date | null;
    /** Always `null`; the guest does not track creation time. */
    readonly birthtime: Date | null;
    readonly dev: number;
    readonly ino: number;
    /** The full mode, including the file type bits. */
    readonly mode: number;
    readonly nlink: number;
    readonly uid: number;
    readonly gid: number;
    /** Size in 512-byte blocks. */
    readonly blocks: number;
}
/** One entry yielded by `guest.fs.readDir`. */
export interface DirEntry {
    readonly name: string;
    readonly isFile: boolean;
    readonly isDirectory: boolean;
    readonly isSymlink: boolean;
}
/**
 * Options for `guest.fs.open`. Without `write` or `append` the file opens
 * read-only.
 */
export interface OpenOptions {
    read?: boolean;
    write?: boolean;
    /** Open for appending: every write goes to the end of the file. */
    append?: boolean;
    /** Truncate the file to zero length on open. */
    truncate?: boolean;
    /** Create the file if it does not exist. */
    create?: boolean;
    /** Create the file, failing with `"EEXIST"` if it already exists. */
    createNew?: boolean;
    /** Permission bits for a created file. */
    mode?: number;
}
/** Options for `guest.fs.writeFile` and `guest.fs.writeTextFile`. */
export interface WriteFileOptions {
    /** Append to the file instead of truncating it. */
    append?: boolean;
    /** Create the file if it does not exist. Defaults to `true`. */
    create?: boolean;
    /** Create the file, failing with `"EEXIST"` if it already exists. */
    createNew?: boolean;
    /** Permission bits for a created file. */
    mode?: number;
    signal?: AbortSignal;
}
/** Options for `guest.fs.mkdir`. */
export interface MkdirOptions {
    /** Create missing parents, and do not fail if the directory exists. */
    recursive?: boolean;
    /** Permission bits for the created directory. */
    mode?: number;
}
/** The starting point for `FsFile.seek`, matching `lseek`'s `whence`. */
export declare const SeekMode: {
    readonly Start: 0;
    readonly Current: 1;
    readonly End: 2;
};
export type SeekMode = (typeof SeekMode)[keyof typeof SeekMode];
export declare function stat_to_info(st: InstanceType<typeof Stat>): FileInfo;
export declare function open_flags(options?: OpenOptions): number;
/**
 * An open guest file, returned by `guest.fs.open`.
 *
 * Reads and writes share the guest file offset, so operations on an `FsFile`
 * are serialized. The file is an async disposable: `await using` closes it
 * when the block ends.
 */
export declare class FsFile implements AsyncDisposable {
    #private;
    /** The file as a byte stream, read from the current offset to the end. */
    readonly readable: ReadableStream<Uint8Array>;
    /** The file as a byte sink; each write goes to the current offset. */
    readonly writable: WritableStream<Uint8Array>;
    constructor(fd: GuestFd);
    /**
     * Reads up to `buffer.byteLength` bytes at the current offset into
     * `buffer`. Resolves to the number of bytes read, or `null` at end of
     * file.
     */
    read(buffer: Uint8Array): Promise<number | null>;
    write(buffer: Uint8Array): Promise<number>;
    seek(offset: number | bigint, whence: SeekMode): Promise<number>;
    /** Metadata for the open file. */
    stat(): Promise<FileInfo>;
    /** Truncates the file to `length` bytes, defaulting to empty. */
    truncate(length?: number): Promise<void>;
    /** Flushes the file's data to the underlying storage. */
    sync(): Promise<void>;
    /** Closes the file. Also called when an `await using` scope ends. */
    close(): Promise<void>;
    [Symbol.asyncDispose](): Promise<void>;
}
