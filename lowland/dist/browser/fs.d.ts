import { type FS, type FSAttributes, type FSCreateContext, type FSDirectoryEntry, type FSSetAttributes, type FSTimestamp } from "../devices/fs.ts";
interface Metadata {
    mode: number;
    uid: number;
    gid: number;
    atime: FSTimestamp;
    mtime: FSTimestamp;
    mtime_override: boolean;
    ctime: FSTimestamp;
}
declare class Node {
    parts: string[];
    handle: FileSystemHandle;
    metadata: Metadata;
    mutation: Promise<void>;
    attached: boolean;
    constructor(parts: string[], handle: FileSystemHandle, metadata: Metadata);
}
/**
 * A virtio-fs backend for a browser `FileSystemDirectoryHandle`.
 *
 * The browser File System API exposes no Unix ownership, permissions, links,
 * or inode metadata. This adapter presents conventional synthetic values for
 * them and keeps chmod/chown/timestamp changes for the lifetime of this object.
 *
 * Rename copies to the destination and then removes the source because the
 * portable API has no atomic namespace rename. Replacing a destination first
 * removes it, as required by package managers and other normal Linux software.
 * Failure can therefore lose the old destination, leave a partial new one, or
 * leave both names if removing the source fails.
 *
 * Browser handles cannot keep an unlinked file alive like a POSIX descriptor.
 * When this adapter observes removal, existing descriptors become stale and
 * fail rather than targeting a new entry created at the same path. An external
 * remove-and-recreate with no observed missing state cannot be distinguished.
 * Writes and truncations through one adapter are serialized per node and wait
 * for a rename of their file to finish, and its namespace operations are
 * serialized across the whole adapter, but other adapters or applications can
 * still race its portable API operations.
 */
export declare class BrowserFS implements FS<Node, Node> {
    #private;
    readonly root: Node;
    constructor(root: FileSystemDirectoryHandle);
    lookup(parent: Node, name: string): Promise<Node | undefined>;
    getattr(node: Node): Promise<FSAttributes>;
    setattr(node: Node, changes: FSSetAttributes): Promise<FSAttributes>;
    open(node: Node, flags: number): Promise<Node>;
    create(parent: Node, name: string, flags: number, context: FSCreateContext): Promise<{
        node: Node;
        handle: Node;
    }>;
    read(node: Node, _handle: Node, offset: bigint, length: number): Promise<Uint8Array<ArrayBuffer>>;
    write(node: Node, _handle: Node, offset: bigint, data: Uint8Array): Promise<number>;
    flush(): Promise<void>;
    fsync(): Promise<void>;
    opendir(node: Node): Promise<Node>;
    readdir(node: Node, _handle: Node): Promise<FSDirectoryEntry<Node>[]>;
    mkdir(parent: Node, name: string, context: FSCreateContext): Promise<Node>;
    unlink(parent: Node, name: string): Promise<void>;
    rmdir(parent: Node, name: string): Promise<void>;
    rename(old_parent: Node, old_name: string, new_parent: Node, new_name: string): Promise<void>;
}
export {};
