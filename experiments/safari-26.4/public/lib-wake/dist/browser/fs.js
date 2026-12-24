// SPDX-License-Identifier: MIT
import { SystemError } from "../internal/error.js";
const FileType = {
    directory: 0o040000,
    file: 0o100000,
};
const OpenFlags = {
    EXCLUSIVE: 0x80,
    TRUNCATE: 0x200,
};
function now() {
    const milliseconds = Date.now();
    return {
        seconds: BigInt(Math.floor(milliseconds / 1000)),
        nanoseconds: (milliseconds % 1000) * 1_000_000,
    };
}
// A change time after `previous`, even within its millisecond.
function after(previous) {
    const time = now();
    const nanoseconds = previous.nanoseconds ?? 0;
    if (time.seconds > previous.seconds ||
        (time.seconds === previous.seconds && time.nanoseconds > nanoseconds)) {
        return time;
    }
    return nanoseconds < 999_999_999
        ? { seconds: previous.seconds, nanoseconds: nanoseconds + 1 }
        : { seconds: previous.seconds + 1n, nanoseconds: 0 };
}
function valid_name(name) {
    if (name.length === 0 ||
        name === "." ||
        name === ".." ||
        name.includes("/") ||
        name.includes("\0")) {
        throw new SystemError("EINVAL", "invalid path component");
    }
    return name;
}
function opfs_error(error) {
    if (error instanceof SystemError)
        throw error;
    const name = error instanceof DOMException ? error.name : "";
    const code = {
        InvalidModificationError: "ENOTEMPTY",
        NoModificationAllowedError: "EACCES",
        NotAllowedError: "EACCES",
        NotFoundError: "ENOENT",
        QuotaExceededError: "ENOSPC",
        TypeMismatchError: "EINVAL",
    }[name] ?? "EIO";
    throw new SystemError(code, error instanceof Error ? error.message : String(error));
}
async function opfs_call(operation) {
    try {
        return await operation;
    }
    catch (error) {
        opfs_error(error);
    }
}
function checked_offset(value) {
    const result = Number(value);
    if (!Number.isSafeInteger(result) || result < 0) {
        throw new SystemError("EINVAL", "offset exceeds JavaScript's integer range");
    }
    return result;
}
class Node {
    parts;
    handle;
    metadata;
    mutation = Promise.resolve();
    // Browser handles identify a locator rather than an inode generation and may
    // resolve a same-path recreation. Once removal is observed, permanently
    // detach this generation so old guest handles fail instead of retargeting it.
    attached = true;
    constructor(parts, handle, metadata) {
        this.parts = parts;
        this.handle = handle;
        this.metadata = metadata;
    }
}
class Handle {
    node;
    constructor(node) {
        this.node = node;
    }
}
function default_metadata(kind) {
    const timestamp = now();
    return {
        mode: FileType[kind] | (kind === "directory" ? 0o755 : 0o644),
        uid: 0,
        gid: 0,
        atime: timestamp,
        mtime: timestamp,
        mtimeOverride: false,
        ctime: timestamp,
    };
}
/**
 * A virtio-fs backend for a browser `FileSystemDirectoryHandle`.
 *
 * The browser File System API exposes no Unix ownership, permissions, links,
 * or inode metadata. This adapter presents conventional synthetic values for
 * them and keeps chmod/chown/timestamp changes for the lifetime of this object.
 *
 * Rename copies to the destination and then removes the source because the
 * portable API has no atomic namespace rename. A regular file keeps its old
 * contents until the replacement stream closes successfully. A failed source
 * removal can leave both names. Directory copies can leave partial results.
 *
 * A write from outside this adapter, by the page or another adapter, shows
 * only as a change of the file's lastModified, which moves its change time.
 * WebKit keeps lastModified in whole seconds, so there a rewrite of the same
 * size within the second of the previous write goes unseen, and the guest
 * may keep running what it cached of the old contents.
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
export class BrowserFS {
    root;
    #nodes = new Map();
    // Namespace operations await the browser between observing a path and
    // recording the result in #nodes, so overlapping ones could apply a stale
    // observation over a newer one: a lookup that saw no entry would detach a
    // node another call had just created there. Running them one at a time
    // keeps #nodes consistent with this adapter's own changes. The virtio-fs
    // device already issues requests one at a time, so this costs it nothing.
    #namespace = Promise.resolve();
    constructor(root) {
        this.root = new Node([], root, default_metadata("directory"));
        this.#nodes.set("", this.root);
    }
    #as_node(node) {
        if (!(node instanceof Node)) {
            throw new SystemError("EINVAL", "node belongs to another filesystem");
        }
        if (!node.attached) {
            throw new SystemError("ENOENT", "filesystem node is no longer attached");
        }
        return node;
    }
    #directory(node) {
        const result = this.#as_node(node);
        if (result.handle.kind !== "directory") {
            throw new SystemError("ENOTDIR");
        }
        return result.handle;
    }
    #remember(parts, handle) {
        const key = parts.join("/");
        let node = this.#nodes.get(key);
        if (!node) {
            node = new Node(parts, handle, default_metadata(handle.kind));
            this.#nodes.set(key, node);
        }
        else {
            node.handle = handle;
        }
        return node;
    }
    #forget(parts) {
        const key = parts.join("/");
        for (const [candidate, node] of this.#nodes) {
            if (candidate === key || candidate.startsWith(`${key}/`)) {
                node.attached = false;
                this.#nodes.delete(candidate);
            }
        }
    }
    #open_handle(node, handle) {
        const current = this.#as_node(node);
        if (!(handle instanceof Handle) || handle.node !== current) {
            throw new SystemError("EBADF");
        }
        return current;
    }
    async #acquire(node) {
        const previous = node.mutation;
        const completion = Promise.withResolvers();
        node.mutation = completion.promise;
        await previous;
        return completion.resolve;
    }
    async #mutate(node, operation) {
        const release = await this.#acquire(node);
        try {
            return await operation();
        }
        finally {
            release();
        }
    }
    async #exclusive(operation) {
        const previous = this.#namespace;
        const completion = Promise.withResolvers();
        this.#namespace = completion.promise;
        await previous;
        try {
            return await operation();
        }
        finally {
            completion.resolve();
        }
    }
    async #child(parent, name) {
        try {
            return await parent.getDirectoryHandle(name);
        }
        catch (error) {
            if (!(error instanceof DOMException) ||
                !["NotFoundError", "TypeMismatchError"].includes(error.name)) {
                opfs_error(error);
            }
        }
        try {
            return await parent.getFileHandle(name);
        }
        catch (error) {
            if (error instanceof DOMException &&
                ["NotFoundError", "TypeMismatchError"].includes(error.name)) {
                return undefined;
            }
            opfs_error(error);
        }
    }
    lookup(parent, name) {
        return this.#exclusive(() => this.#lookup(parent, name));
    }
    async #lookup(parent, name) {
        const parent_node = this.#as_node(parent);
        const parts = [...parent_node.parts, valid_name(name)];
        const handle = await this.#child(this.#directory(parent), name);
        if (!handle) {
            this.#forget(parts);
            return undefined;
        }
        return this.#remember(parts, handle);
    }
    async getattr(node) {
        const current = this.#as_node(node);
        let size = 0n;
        if (current.handle.kind === "file") {
            const file = await this.#observe(current);
            size = BigInt(file.size);
            if (!current.metadata.mtimeOverride) {
                current.metadata.mtime = {
                    seconds: BigInt(Math.floor(file.lastModified / 1000)),
                    nanoseconds: (file.lastModified % 1000) * 1_000_000,
                };
            }
        }
        return {
            mode: current.metadata.mode,
            size,
            nlink: current.handle.kind === "directory" ? 2 : 1,
            uid: current.metadata.uid,
            gid: current.metadata.gid,
            blockSize: 4096,
            atime: current.metadata.atime,
            mtime: current.metadata.mtime,
            ctime: current.metadata.ctime,
        };
    }
    // Reads a file and notes whether the page or another adapter wrote it
    // since this adapter last looked. If so, its time counts again over one
    // the guest set, and the change time moves, as for a write here: the
    // guest's caches of the file, such as its exec cache, go by stat.
    async #observe(current) {
        const file = await opfs_call(current.handle.getFile());
        const seen = current.metadata.lastModified;
        current.metadata.lastModified = file.lastModified;
        if (seen !== undefined && seen !== file.lastModified) {
            current.metadata.mtimeOverride = false;
            current.metadata.ctime = after(current.metadata.ctime);
        }
        return file;
    }
    async setattr(node, changes) {
        const current = this.#as_node(node);
        return await this.#mutate(current, async () => {
            this.#as_node(current);
            // A write from outside that this adapter has not seen yet comes before
            // these times, which must outlast it.
            if (changes.mtime !== undefined && current.handle.kind === "file") {
                await this.#observe(current);
            }
            if (changes.size !== undefined) {
                if (current.handle.kind !== "file") {
                    throw new SystemError("EISDIR");
                }
                const writable = await opfs_call(current.handle.createWritable({
                    keepExistingData: true,
                }));
                try {
                    await opfs_call(writable.truncate(checked_offset(changes.size)));
                }
                finally {
                    await opfs_call(writable.close());
                }
                // Truncation changes the backing file, so its native timestamp becomes
                // authoritative unless this setattr also supplies an explicit mtime.
                current.metadata.mtimeOverride = false;
                current.metadata.lastModified = undefined;
            }
            if (changes.mode !== undefined) {
                current.metadata.mode = (current.metadata.mode & 0o170000) | (changes.mode & 0o7777);
            }
            if (changes.uid !== undefined)
                current.metadata.uid = changes.uid;
            if (changes.gid !== undefined)
                current.metadata.gid = changes.gid;
            if (changes.atime !== undefined) {
                current.metadata.atime = changes.atime === "now" ? now() : changes.atime;
            }
            if (changes.mtime !== undefined) {
                current.metadata.mtime = changes.mtime === "now" ? now() : changes.mtime;
                current.metadata.mtimeOverride = true;
            }
            if (changes.ctime !== undefined)
                current.metadata.ctime = changes.ctime;
            else
                current.metadata.ctime = now();
            return await this.getattr(current);
        });
    }
    async open(node, flags) {
        const current = this.#as_node(node);
        if (current.handle.kind !== "file") {
            throw new SystemError("EISDIR");
        }
        if (flags & OpenFlags.TRUNCATE) {
            await this.setattr(current, { size: 0n });
        }
        return new Handle(current);
    }
    create(parent, name, flags, context) {
        return this.#exclusive(() => this.#create(parent, name, flags, context));
    }
    async #create(parent, name, flags, context) {
        name = valid_name(name);
        const parent_node = this.#as_node(parent);
        const directory = this.#directory(parent);
        const existing = await this.#child(directory, name);
        if (existing) {
            if (flags & OpenFlags.EXCLUSIVE) {
                throw new SystemError("EEXIST");
            }
            if (existing.kind !== "file") {
                throw new SystemError("EISDIR");
            }
        }
        const file = existing ?? (await opfs_call(directory.getFileHandle(name, { create: true })));
        const node = this.#remember([...parent_node.parts, name], file);
        if (!existing) {
            node.metadata.mode = FileType.file | (context.mode & 0o7777);
            node.metadata.uid = context.uid;
            node.metadata.gid = context.gid;
        }
        if (flags & OpenFlags.TRUNCATE)
            await this.setattr(node, { size: 0n });
        return { node, handle: new Handle(node) };
    }
    async read(node, handle, offset, length) {
        const current = this.#open_handle(node, handle);
        if (current.handle.kind !== "file") {
            throw new SystemError("EISDIR");
        }
        const file = await opfs_call(current.handle.getFile());
        current.metadata.atime = now();
        return new Uint8Array(await opfs_call(file.slice(checked_offset(offset), checked_offset(offset) + length).arrayBuffer()));
    }
    async write(node, handle, offset, data) {
        const current = this.#open_handle(node, handle);
        return await this.#mutate(current, async () => {
            this.#open_handle(node, handle);
            if (current.handle.kind !== "file") {
                throw new SystemError("EISDIR");
            }
            const writable = await opfs_call(current.handle.createWritable({
                keepExistingData: true,
            }));
            try {
                await opfs_call(writable.seek(checked_offset(offset)));
                const copy = new Uint8Array(data.byteLength);
                copy.set(data);
                await opfs_call(writable.write(copy.buffer));
            }
            finally {
                await opfs_call(writable.close());
            }
            current.metadata.mtime = now();
            current.metadata.mtimeOverride = false;
            current.metadata.ctime = current.metadata.mtime;
            current.metadata.lastModified = undefined;
            return data.byteLength;
        });
    }
    // OPFS commits each write when its writable closes, so a file is durable by
    // the time `write` resolves; flush and fsync have nothing left to do.
    async flush() { }
    async fsync() { }
    async opendir(node) {
        this.#directory(node);
        return new Handle(this.#as_node(node));
    }
    readdir(node, handle) {
        return this.#exclusive(() => this.#readdir(node, handle));
    }
    async #readdir(node, handle) {
        const current = this.#open_handle(node, handle);
        const result = [];
        for await (const [name, handle] of this.#directory(node).entries()) {
            const child = this.#remember([...current.parts, name], handle);
            result.push({ name, node: child, mode: child.metadata.mode });
        }
        return result;
    }
    mkdir(parent, name, context) {
        return this.#exclusive(() => this.#mkdir(parent, name, context));
    }
    async #mkdir(parent, name, context) {
        name = valid_name(name);
        const parent_node = this.#as_node(parent);
        if (await this.#child(this.#directory(parent), name)) {
            throw new SystemError("EEXIST");
        }
        const handle = await opfs_call(this.#directory(parent).getDirectoryHandle(name, { create: true }));
        const node = this.#remember([...parent_node.parts, name], handle);
        node.metadata.mode = FileType.directory | (context.mode & 0o7777);
        node.metadata.uid = context.uid;
        node.metadata.gid = context.gid;
        return node;
    }
    unlink(parent, name) {
        return this.#exclusive(() => this.#unlink(parent, name));
    }
    async #unlink(parent, name) {
        name = valid_name(name);
        const child = await this.#lookup(parent, name);
        if (!child)
            throw new SystemError("ENOENT");
        if (this.#as_node(child).handle.kind !== "file") {
            throw new SystemError("EISDIR");
        }
        await opfs_call(this.#directory(parent).removeEntry(name));
        this.#forget([...this.#as_node(parent).parts, name]);
    }
    rmdir(parent, name) {
        return this.#exclusive(() => this.#rmdir(parent, name));
    }
    async #rmdir(parent, name) {
        name = valid_name(name);
        const child = await this.#lookup(parent, name);
        if (!child)
            throw new SystemError("ENOENT");
        if (this.#as_node(child).handle.kind !== "directory") {
            throw new SystemError("ENOTDIR");
        }
        await opfs_call(this.#directory(parent).removeEntry(name));
        this.#forget([...this.#as_node(parent).parts, name]);
    }
    // Copies `source` to `name` in `destination`. Records in `times` the
    // lastModified of each file it copies, by its path below `source`.
    async #copy(source, destination, name, times, path = "") {
        if (source.kind === "file") {
            const input = await opfs_call(source.getFile());
            times.set(path, input.lastModified);
            const output = await opfs_call(destination.getFileHandle(name, { create: true }));
            const writable = await opfs_call(output.createWritable());
            // pipeTo closes the destination after success and aborts it if reading
            // the source fails, without materializing the complete file in memory.
            await opfs_call(input.stream().pipeTo(writable));
            return output;
        }
        const output = await opfs_call(destination.getDirectoryHandle(name, { create: true }));
        for await (const [child_name, child] of source.entries()) {
            await this.#copy(child, output, child_name, times, path ? `${path}/${child_name}` : child_name);
        }
        return output;
    }
    rename(oldParent, oldName, newParent, newName) {
        return this.#exclusive(() => this.#rename(oldParent, oldName, newParent, newName));
    }
    async #rename(oldParent, oldName, newParent, newName) {
        oldName = valid_name(oldName);
        newName = valid_name(newName);
        const old_parent = this.#as_node(oldParent);
        const new_parent = this.#as_node(newParent);
        if (old_parent === new_parent && oldName === newName)
            return;
        const source = await this.#lookup(old_parent, oldName);
        if (!source)
            throw new SystemError("ENOENT");
        const source_node = this.#as_node(source);
        const old_parts = [...old_parent.parts, oldName];
        const new_parts = [...new_parent.parts, newName];
        if (source_node.handle.kind === "directory" &&
            new_parts.slice(0, old_parts.length).join("/") === old_parts.join("/")) {
            throw new SystemError("EINVAL", "cannot move a directory into itself");
        }
        // Rename copies the source and then removes it, so a write landing on the
        // source after its data was copied would be lost. Every file the copy
        // reads that a guest can write has a node here: guests reach files only
        // through lookup, create and readdir, which cannot run until this rename
        // finishes. Hold each moving node's mutation lock, which waits for writes
        // and truncations in flight and queues new ones until the nodes point at
        // the copy.
        const old_key = old_parts.join("/");
        const moved = [...this.#nodes].filter(([key]) => key === old_key || key.startsWith(`${old_key}/`));
        const existing = await this.#lookup(new_parent, newName);
        if (existing && (await this.#same_entry(old_parent, oldName, new_parent, newName))) {
            throw new SystemError("EEXIST", "the new name differs only by case, and is the same file");
        }
        const releases = [];
        try {
            for (const [, node] of moved)
                releases.push(await this.#acquire(node));
            // A write to the old destination must not commit over its replacement.
            if (existing)
                releases.push(await this.#acquire(existing));
            await this.#move(old_parent, oldName, new_parent, newName, source_node, moved, existing);
        }
        finally {
            for (const release of releases)
                release();
        }
    }
    // On a disk that ignores case, as macOS and Windows do, both names find one
    // file, and removing the old one after the copy would delete it. Only a
    // listing tells the name it has: isSameEntry() compares paths in Chrome.
    async #same_entry(old_parent, oldName, new_parent, newName) {
        const fold = (name) => name.normalize().toLowerCase();
        if (old_parent !== new_parent || fold(oldName) !== fold(newName))
            return false;
        for await (const [name] of this.#directory(new_parent).entries()) {
            if (name === newName)
                return false;
        }
        return true;
    }
    async #move(old_parent, oldName, new_parent, newName, source_node, moved, existing) {
        const old_parts = [...old_parent.parts, oldName];
        const new_parts = [...new_parent.parts, newName];
        if (existing) {
            const existing_node = this.#as_node(existing);
            if (source_node.handle.kind === "directory" && existing_node.handle.kind !== "directory") {
                throw new SystemError("ENOTDIR");
            }
            if (source_node.handle.kind === "file" && existing_node.handle.kind !== "file") {
                throw new SystemError("EISDIR");
            }
            if (existing_node.handle.kind === "directory") {
                // Only an empty directory may be replaced.
                await opfs_call(this.#directory(new_parent).removeEntry(newName));
                this.#forget(new_parts);
            }
        }
        const destination = this.#directory(new_parent);
        const replacing_file = existing?.handle.kind === "file";
        let copied;
        const source_times = new Map();
        try {
            // createWritable stages the new bytes privately. Leave an existing
            // file in place until close commits them, even if we run out of space.
            copied = await this.#copy(source_node.handle, destination, newName, source_times);
            if (replacing_file)
                this.#forget(new_parts);
            await opfs_call(this.#directory(old_parent).removeEntry(oldName, {
                recursive: source_node.handle.kind === "directory",
            }));
        }
        catch (error) {
            // Only roll back an entry we created. A replacement either still has
            // the original data or has already committed the new contents.
            if (!replacing_file) {
                await destination
                    .removeEntry(newName, { recursive: source_node.handle.kind === "directory" })
                    .catch(() => { });
            }
            throw error;
        }
        moved.sort(([, left], [, right]) => left.parts.length - right.parts.length);
        for (const [key, node] of moved) {
            const relative = node.parts.slice(old_parts.length);
            let handle = copied;
            for (const component of relative) {
                if (handle.kind !== "directory")
                    throw new SystemError("EIO");
                const child = await this.#child(handle, component);
                if (!child)
                    throw new SystemError("EIO");
                handle = child;
            }
            node.handle = handle;
            // The copy is a write of its own, which must not count as one from
            // outside. One from outside that this adapter had not yet seen still
            // does.
            if (handle.kind === "file" &&
                node.metadata.lastModified !== undefined &&
                node.metadata.lastModified === source_times.get(relative.join("/"))) {
                const file = await opfs_call(handle.getFile());
                node.metadata.lastModified = file.lastModified;
            }
            this.#nodes.delete(key);
            node.parts = [...new_parts, ...relative];
            this.#nodes.set(node.parts.join("/"), node);
        }
    }
}
