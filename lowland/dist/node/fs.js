// SPDX-License-Identifier: MIT
import { checked_number, FSError, validate_name, } from "../devices/fs.js";
import { constants } from "node:fs";
import { access, chmod, lchown, lstat, lutimes, mkdir, open, readdir, readlink, realpath, rename, rmdir, statfs, symlink, unlink, } from "node:fs/promises";
import path from "node:path";
const known_errors = new Set([
    "EACCES",
    "EBADF",
    "EEXIST",
    "EINVAL",
    "EIO",
    "EISDIR",
    "ELOOP",
    "ENAMETOOLONG",
    "ENOENT",
    "ENOSPC",
    "ENOSYS",
    "ENOTDIR",
    "ENOTEMPTY",
    "EOPNOTSUPP",
    "EPERM",
    "EROFS",
]);
function filesystem_error(error) {
    if (error instanceof FSError)
        throw error;
    const code = error?.code;
    if (code && known_errors.has(code)) {
        throw new FSError(code, error.message);
    }
    throw new FSError("EIO", error instanceof Error ? error.message : String(error));
}
async function node_call(operation) {
    try {
        return await operation;
    }
    catch (error) {
        filesystem_error(error);
    }
}
function seconds(nanoseconds) {
    return {
        seconds: nanoseconds / 1000000000n,
        nanoseconds: Number(nanoseconds % 1000000000n),
    };
}
function attributes(stats) {
    return {
        mode: Number(stats.mode),
        size: stats.size,
        blocks: stats.blocks,
        nlink: Number(stats.nlink),
        uid: Number(stats.uid),
        gid: Number(stats.gid),
        rdev: Number(stats.rdev),
        blockSize: Number(stats.blksize),
        atime: seconds(stats.atimeNs),
        mtime: seconds(stats.mtimeNs),
        ctime: seconds(stats.ctimeNs),
    };
}
// The guest uses asm-generic Linux open flags. Translate them rather than
// relying on their values happening to match the host's node:fs constants.
const linux_open = {
    access: 0x3,
    readonly: 0,
    writeonly: 0x1,
    readwrite: 0x2,
    create: 0x40,
    exclusive: 0x80,
    no_terminal: 0x100,
    truncate: 0x200,
    append: 0x400,
    nonblocking: 0x800,
    data_sync: 0x1000,
    direct: 0x4000,
    large_file: 0x8000,
    directory: 0x10000,
    no_follow: 0x20000,
    no_atime: 0x40000,
    close_on_exec: 0x80000,
    sync: 0x100000,
    path: 0x200000,
    temporary_file: 0x400000,
};
const host_constants = constants;
function translate_open_flags(flags) {
    let remaining = flags;
    const access = remaining & linux_open.access;
    remaining &= ~linux_open.access;
    let result;
    if (access === linux_open.readonly)
        result = constants.O_RDONLY;
    else if (access === linux_open.writeonly)
        result = constants.O_WRONLY;
    else if (access === linux_open.readwrite)
        result = constants.O_RDWR;
    else
        throw new FSError("EINVAL", "invalid Linux open access mode");
    const map = (linux, host, name) => {
        if (!(remaining & linux))
            return;
        remaining &= ~linux;
        if (host === undefined) {
            throw new FSError("EOPNOTSUPP", `${name} is not supported by this host`);
        }
        result |= host;
    };
    map(linux_open.create, constants.O_CREAT, "O_CREAT");
    map(linux_open.exclusive, constants.O_EXCL, "O_EXCL");
    map(linux_open.no_terminal, constants.O_NOCTTY, "O_NOCTTY");
    map(linux_open.truncate, constants.O_TRUNC, "O_TRUNC");
    map(linux_open.append, constants.O_APPEND, "O_APPEND");
    map(linux_open.nonblocking, constants.O_NONBLOCK, "O_NONBLOCK");
    if (remaining & linux_open.sync) {
        remaining &= ~(linux_open.sync | linux_open.data_sync);
        result |= constants.O_SYNC;
    }
    else {
        map(linux_open.data_sync, host_constants.O_DSYNC, "O_DSYNC");
    }
    map(linux_open.direct, host_constants.O_DIRECT, "O_DIRECT");
    map(linux_open.directory, constants.O_DIRECTORY, "O_DIRECTORY");
    map(linux_open.no_follow, constants.O_NOFOLLOW, "O_NOFOLLOW");
    map(linux_open.no_atime, host_constants.O_NOATIME, "O_NOATIME");
    // File descriptors never cross the JavaScript boundary, and Node already
    // opens its own descriptors close-on-exec. O_LARGEFILE is similarly a guest
    // ABI implementation detail rather than a host open mode.
    remaining &= ~(linux_open.large_file | linux_open.close_on_exec);
    if (remaining & (linux_open.path | linux_open.temporary_file)) {
        throw new FSError("EOPNOTSUPP", "unsupported Linux open mode");
    }
    if (remaining !== 0) {
        throw new FSError("EINVAL", `unsupported Linux open flags 0x${remaining.toString(16)}`);
    }
    return result;
}
function may_write(flags) {
    const access = flags & linux_open.access;
    return (access === linux_open.writeonly ||
        access === linux_open.readwrite ||
        (flags &
            (linux_open.create | linux_open.truncate | linux_open.append | linux_open.temporary_file)) !==
            0);
}
/** A directory entry's file type, as mode bits (S_IFMT), from readdir's own types. */
function dirent_mode(entry) {
    if (entry.isFile())
        return 0o100000;
    if (entry.isDirectory())
        return 0o040000;
    if (entry.isSymbolicLink())
        return 0o120000;
    if (entry.isFIFO())
        return 0o010000;
    if (entry.isSocket())
        return 0o140000;
    if (entry.isCharacterDevice())
        return 0o020000;
    if (entry.isBlockDevice())
        return 0o060000;
    return undefined;
}
class Node {
    parts;
    attached = true;
    /** Known nodes directly below this one, so removal and rename visit only them. */
    children = new Map();
    constructor(parts) {
        this.parts = parts;
    }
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
export class NodeFS {
    root;
    readOnly;
    #root_path;
    #nodes = new Map();
    #path_tail = Promise.resolve();
    constructor(root, options = {}) {
        this.root = new Node([]);
        this.readOnly = options.readOnly ?? false;
        this.#nodes.set("", this.root);
        this.#root_path = node_call(realpath(path.resolve(root)));
    }
    // Keep validation and its later pathname syscall together relative to every
    // other operation through this adapter. Host namespace changes remain the
    // documented limitation above.
    #path_operation(operation) {
        const result = this.#path_tail.then(operation, operation);
        this.#path_tail = result.then(() => undefined, () => undefined);
        return result;
    }
    #writable() {
        if (this.readOnly)
            throw new FSError("EROFS", "filesystem is read-only");
    }
    #node(parts) {
        const key = parts.join("/");
        let node = this.#nodes.get(key);
        if (!node) {
            node = new Node(parts);
            this.#nodes.set(key, node);
            // Register with the parent so #forget and rename can walk the subtree
            // instead of scanning every node.
            this.#node(parts.slice(0, -1)).children.set(parts[parts.length - 1], node);
        }
        return node;
    }
    #parts(node) {
        if (!node.attached) {
            throw new FSError("ENOENT", "filesystem node is no longer attached");
        }
        return node.parts;
    }
    #child_parts(parent, name) {
        // Windows separates paths with more than the slash a guest cannot send.
        if (name.includes(path.sep))
            throw new FSError("EINVAL", "invalid path component");
        return [...this.#parts(parent), validate_name(name)];
    }
    async #path(parts) {
        const root = await this.#root_path;
        const result = path.resolve(root, ...parts);
        const relative = path.relative(root, result);
        if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
            throw new FSError("EACCES", "path escapes the shared directory");
        }
        return result;
    }
    async #validated_path(parts) {
        // This proves containment only for the namespace observed now. The later
        // Node pathname syscall resolves ancestors again, so this cannot be a
        // security boundary against concurrent host mutation. Closing that race
        // requires descriptor-relative/openat2 operations Node does not expose.
        const root = await this.#root_path;
        const result = await this.#path(parts);
        const parent = parts.length === 0 ? result : path.dirname(result);
        const actual_parent = await node_call(realpath(parent));
        const relative = path.relative(root, actual_parent);
        if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
            throw new FSError("EACCES", "path escapes through a symbolic link");
        }
        return result;
    }
    async #stats(node) {
        return await node_call(lstat(await this.#validated_path(this.#parts(node)), { bigint: true }));
    }
    #forget(parts) {
        const node = this.#nodes.get(parts.join("/"));
        if (!node || node === this.root)
            return;
        this.#nodes.get(parts.slice(0, -1).join("/"))?.children.delete(parts[parts.length - 1]);
        const detach = (n) => {
            this.#nodes.delete(n.parts.join("/"));
            n.attached = false;
            for (const child of n.children.values())
                detach(child);
            n.children.clear();
        };
        detach(node);
    }
    async lookup(parent, name) {
        return await this.#path_operation(async () => {
            const parts = this.#child_parts(parent, name);
            const node = this.#node(parts);
            try {
                await this.#stats(node);
                return node;
            }
            catch (error) {
                if (error instanceof FSError && error.errno === 2) {
                    this.#forget(parts);
                    return undefined;
                }
                throw error;
            }
        });
    }
    async getattr(node, handle) {
        if (handle?.file) {
            return attributes(await node_call(handle.file.stat({ bigint: true })));
        }
        return await this.#path_operation(async () => attributes(await this.#stats(node)));
    }
    async readlink(node) {
        return await this.#path_operation(async () => node_call(readlink(await this.#validated_path(this.#parts(node)))));
    }
    async symlink(parent, name, target, _context) {
        this.#writable();
        return await this.#path_operation(async () => {
            const parts = this.#child_parts(parent, name);
            await node_call(symlink(target, await this.#validated_path(parts)));
            return this.#node(parts);
        });
    }
    async #setattr(node, changes, file) {
        const target = file ? undefined : await this.#validated_path(this.#parts(node));
        const current = async () => file ? await node_call(file.stat({ bigint: true })) : await this.#stats(node);
        try {
            if (changes.mode !== undefined) {
                if (file)
                    await file.chmod(changes.mode & 0o7777);
                else {
                    if ((await this.#stats(node)).isSymbolicLink()) {
                        throw new FSError("EOPNOTSUPP", "cannot change a symbolic link's mode");
                    }
                    await chmod(target, changes.mode & 0o7777);
                }
            }
            if (changes.uid !== undefined || changes.gid !== undefined) {
                const existing = await current();
                const uid = changes.uid ?? Number(existing.uid);
                const gid = changes.gid ?? Number(existing.gid);
                if (file)
                    await file.chown(uid, gid);
                else
                    await lchown(target, uid, gid);
            }
            if (changes.size !== undefined) {
                const size = checked_number(changes.size);
                if (file)
                    await file.truncate(size);
                else {
                    const temporary = await open(target, constants.O_WRONLY | constants.O_NOFOLLOW);
                    try {
                        await temporary.truncate(size);
                    }
                    finally {
                        await temporary.close();
                    }
                }
            }
            if (changes.atime !== undefined || changes.mtime !== undefined) {
                const existing = await current();
                const now = new Date();
                const to_date = (value, fallback) => {
                    if (value === undefined)
                        return new Date(Number(fallback / 1000000n));
                    if (value === "now")
                        return now;
                    return new Date(Number(value.seconds * 1000n) + (value.nanoseconds ?? 0) / 1_000_000);
                };
                const atime = to_date(changes.atime, existing.atimeNs);
                const mtime = to_date(changes.mtime, existing.mtimeNs);
                if (file)
                    await file.utimes(atime, mtime);
                else
                    await lutimes(target, atime, mtime);
            }
            return attributes(await current());
        }
        catch (error) {
            filesystem_error(error);
        }
    }
    async setattr(node, changes, handle) {
        this.#writable();
        if (handle?.file) {
            return await this.#setattr(node, changes, handle.file);
        }
        return await this.#path_operation(async () => this.#setattr(node, changes));
    }
    async open(node, flags) {
        if (this.readOnly && may_write(flags))
            this.#writable();
        const host_flags = translate_open_flags(flags) | constants.O_NOFOLLOW;
        return await this.#path_operation(async () => {
            const target = await this.#validated_path(this.#parts(node));
            return { file: await node_call(open(target, host_flags)) };
        });
    }
    async create(parent, name, flags, context) {
        this.#writable();
        const host_flags = translate_open_flags(flags | linux_open.create) | constants.O_CREAT | constants.O_NOFOLLOW;
        return await this.#path_operation(async () => {
            const parts = this.#child_parts(parent, name);
            const target = await this.#validated_path(parts);
            const file = await node_call(open(target, host_flags, context.mode & 0o7777));
            return { node: this.#node(parts), handle: { file } };
        });
    }
    async read(_node, handle, offset, length) {
        const buffer = new Uint8Array(length);
        const { bytesRead } = await node_call(handle.file.read(buffer, 0, length, checked_number(offset)));
        return buffer.subarray(0, bytesRead);
    }
    async write(_node, handle, offset, data) {
        this.#writable();
        const { bytesWritten } = await node_call(handle.file.write(data, 0, data.byteLength, checked_number(offset)));
        return bytesWritten;
    }
    // FLUSH comes with every close() of a descriptor (each dup's too), which
    // doesn't make data durable on Linux either: fsync() does (FSYNC, below).
    // virtiofsd's flush syncs nothing as well.
    async flush(_node, _handle) { }
    async fsync(_node, { file }, data_only) {
        // A guest may sync a directory, whose handle has no file.
        if (!file)
            throw new FSError("EBADF");
        await node_call(data_only ? file.datasync() : file.sync());
    }
    async release(_node, handle) {
        await node_call(handle.file.close());
    }
    async opendir(node) {
        return await this.#path_operation(async () => {
            const stats = await this.#stats(node);
            if (!stats.isDirectory())
                throw new FSError("ENOTDIR");
            return {};
        });
    }
    async readdir(node, _handle) {
        return await this.#path_operation(async () => {
            const parts = this.#parts(node);
            const target = await this.#validated_path(parts);
            const result = [];
            for (const entry of await node_call(readdir(target, { withFileTypes: true }))) {
                result.push({
                    name: entry.name,
                    node: this.#node([...parts, entry.name]),
                    mode: dirent_mode(entry),
                });
            }
            return result;
        });
    }
    async mkdir(parent, name, context) {
        this.#writable();
        return await this.#path_operation(async () => {
            const parts = this.#child_parts(parent, name);
            await node_call(mkdir(await this.#validated_path(parts), {
                mode: context.mode & 0o7777,
            }));
            return this.#node(parts);
        });
    }
    async unlink(parent, name) {
        this.#writable();
        await this.#path_operation(async () => {
            const parts = this.#child_parts(parent, name);
            await this.#stats(this.#node(parts));
            await node_call(unlink(await this.#validated_path(parts)));
            this.#forget(parts);
        });
    }
    async rmdir(parent, name) {
        this.#writable();
        await this.#path_operation(async () => {
            const parts = this.#child_parts(parent, name);
            await this.#stats(this.#node(parts));
            await node_call(rmdir(await this.#validated_path(parts)));
            this.#forget(parts);
        });
    }
    async rename(old_parent, old_name, new_parent, new_name) {
        this.#writable();
        await this.#path_operation(async () => {
            const old_parts = this.#child_parts(old_parent, old_name);
            const new_parts = this.#child_parts(new_parent, new_name);
            if (old_parts.join("/") === new_parts.join("/"))
                return;
            const source = await this.#validated_path(old_parts);
            await this.#stats(this.#node(old_parts));
            const destination = await this.#validated_path(new_parts);
            await node_call(rename(source, destination));
            this.#forget(new_parts);
            const moved = this.#nodes.get(old_parts.join("/"));
            if (moved) {
                this.#nodes
                    .get(old_parts.slice(0, -1).join("/"))
                    ?.children.delete(old_parts[old_parts.length - 1]);
                const move = (n, parts) => {
                    this.#nodes.delete(n.parts.join("/"));
                    n.parts = parts;
                    this.#nodes.set(parts.join("/"), n);
                    for (const [name, child] of n.children)
                        move(child, [...parts, name]);
                };
                move(moved, new_parts);
                this.#node(new_parts.slice(0, -1)).children.set(new_parts[new_parts.length - 1], moved);
            }
        });
    }
    async access(node, mask) {
        await this.#path_operation(async () => {
            if ((await this.#stats(node)).isSymbolicLink()) {
                throw new FSError("ELOOP");
            }
            await node_call(access(await this.#validated_path(this.#parts(node)), mask));
        });
    }
    async statfs(_node) {
        const stats = await node_call(statfs(await this.#root_path, { bigint: true }));
        return {
            blocks: stats.blocks,
            blocksFree: stats.bfree,
            blocksAvailable: stats.bavail,
            files: stats.files,
            filesFree: stats.ffree,
            blockSize: Number(stats.bsize),
            fragmentSize: Number(stats.bsize),
            nameLength: 255,
        };
    }
}
