import { type FS, type FSAttributes, type FSCreateContext, type FSDirectoryEntry, type FSSetAttributes, type FSStat } from "../devices/fs.ts";
import { type FileHandle } from "node:fs/promises";
declare class Node {
    parts: string[];
    attached: boolean;
    /** Known nodes directly below this one, so removal and rename visit only them. */
    readonly children: Map<string, Node>;
    constructor(parts: string[]);
}
interface Handle {
    /** Absent for a directory. */
    readonly file?: FileHandle;
}
export interface NodeFSOptions {
    /** Reject all operations which could modify the shared directory. */
    readOnly?: boolean;
}
/**
 * A virtio-fs backend rooted at a host `node:fs` directory.
 *
 * Symbolic links are returned without following their final targets; the guest
 * kernel resolves them inside the guest namespace. Path and symlink escapes are
 * rejected when the host directory is stable.
 *
 * Use an application-owned directory. This is not a sandbox against another
 * host process concurrently restructuring the shared tree: standard Node APIs
 * cannot resolve every operation beneath a trusted directory descriptor.
 */
export declare class NodeFS implements FS<Node, Handle> {
    #private;
    readonly root: Node;
    readonly readOnly: boolean;
    constructor(root: string, options?: NodeFSOptions);
    lookup(parent: Node, name: string): Promise<Node | undefined>;
    getattr(node: Node, handle?: Handle): Promise<FSAttributes>;
    readlink(node: Node): Promise<string>;
    symlink(parent: Node, name: string, target: string, _context: FSCreateContext): Promise<Node>;
    setattr(node: Node, changes: FSSetAttributes, handle?: Handle): Promise<FSAttributes>;
    open(node: Node, flags: number): Promise<{
        file: FileHandle;
    }>;
    create(parent: Node, name: string, flags: number, context: FSCreateContext): Promise<{
        node: Node;
        handle: {
            file: FileHandle;
        };
    }>;
    read(_node: Node, handle: Handle, offset: bigint, length: number): Promise<Uint8Array<ArrayBuffer>>;
    write(_node: Node, handle: Handle, offset: bigint, data: Uint8Array): Promise<number>;
    flush(_node: Node, _handle: Handle): Promise<void>;
    fsync(_node: Node, { file }: Handle, data_only: boolean): Promise<void>;
    release(_node: Node, handle: Handle): Promise<void>;
    opendir(node: Node): Promise<{}>;
    readdir(node: Node, _handle: Handle): Promise<FSDirectoryEntry<Node>[]>;
    mkdir(parent: Node, name: string, context: FSCreateContext): Promise<Node>;
    unlink(parent: Node, name: string): Promise<void>;
    rmdir(parent: Node, name: string): Promise<void>;
    rename(old_parent: Node, old_name: string, new_parent: Node, new_name: string): Promise<void>;
    access(node: Node, mask: number): Promise<void>;
    statfs(_node: Node): Promise<FSStat>;
}
export {};
