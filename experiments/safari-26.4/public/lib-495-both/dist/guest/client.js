// The public API, composed entirely from the syscall table.
// Every operation here reads like the C it replaces; errno-based control
// flow catches SystemError, because exceptions are the errno channel.
import { AT, DT, E, O, parse_dirents, RESOLVE, SystemError } from "./abi.js";
import { CHUNK, fchmodat, fchownat, fstatat64, ftruncate64, getdents64, mkdirat, mount, openat, openat2, read, readlinkat, renameat, symlinkat, sync, unlinkat, umount2, write, } from "./syscalls.js";
import { FsFile, openFlags, statToInfo, } from "./file.js";
import { ChildProcess, spawn_stdio, spawn_terminal, } from "./process.js";
import { close_after, closing } from "../internal/disposal.js";
/** @internal The executable search path shared by init and spawned programs. */
export const DEFAULT_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
const PIPES = ["pipe", "pipe", "pipe"];
function stdio_of(options) {
    const { stdio } = options;
    if (stdio === undefined)
        return PIPES;
    if (options.terminal)
        throw new TypeError("spawn cannot combine `terminal` and `stdio`");
    if (!Array.isArray(stdio) || stdio.length !== 3) {
        throw new TypeError("spawn `stdio` must have three entries");
    }
    stdio.forEach((spec, fd) => {
        if (spec === "pipe" || spec === "null" || spec instanceof FsFile)
            return;
        if (spec === "stdout" && fd === 2)
            return;
        throw new TypeError(`spawn \`stdio[${fd}]\` cannot be ${String(spec)}`);
    });
    return stdio;
}
export function byte_stream(data) {
    if (data instanceof ReadableStream)
        return data;
    if (data instanceof Blob)
        return data.stream();
    return new ReadableStream({
        start(controller) {
            controller.enqueue(data);
            controller.close();
        },
    });
}
async function write_all(fd, data, signal) {
    let offset = 0;
    while (offset < data.byteLength) {
        signal?.throwIfAborted();
        const written = await write(fd, data.subarray(offset, offset + CHUNK));
        if (written === 0)
            throw new SystemError(E.IO);
        offset += written;
    }
}
function* prefixes(path) {
    const parts = path.split("/");
    let accumulated = "";
    for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        if (part === "") {
            if (i === 0)
                accumulated = "/"; // absolute path root
            continue;
        }
        accumulated =
            accumulated === "" || accumulated === "/" ? accumulated + part : `${accumulated}/${part}`;
        yield accumulated;
    }
}
class GuestClient {
    #session;
    constructor(session) {
        this.#session = session;
    }
    async sync() {
        await sync(this.#session);
    }
    // A move into a new root must resolve symlinks as if already inside it.
    async open_directory_in(root, path) {
        const session = this.#session;
        const how = { flags: O.PATH | O.DIRECTORY | O.CLOEXEC, resolve: RESOLVE.IN_ROOT };
        return await closing(await openat(session, root, O.PATH | O.DIRECTORY | O.CLOEXEC, 0), async (directory) => {
            return await openat2(session, directory, path, how);
        });
    }
    async mount(source, target, options = {}) {
        await mount(this.#session, source, target, options.type ?? null, options.flags ?? 0, options.data ?? null);
    }
    async unmount(target, options = {}) {
        await umount2(this.#session, target, options.flags ?? 0);
    }
    async readFile(path, options = {}) {
        const session = this.#session;
        options.signal?.throwIfAborted();
        return await closing(await openat(session, path, O.RDONLY | O.CLOEXEC, 0), async (fd) => {
            const chunks = [];
            let length = 0;
            for (;;) {
                options.signal?.throwIfAborted();
                const data = await read(fd, CHUNK);
                if (data.byteLength === 0)
                    break;
                chunks.push(data);
                length += data.byteLength;
            }
            const result = new Uint8Array(length);
            let offset = 0;
            for (const chunk of chunks) {
                result.set(chunk, offset);
                offset += chunk.byteLength;
            }
            return result;
        });
    }
    async readTextFile(path, options = {}) {
        return new TextDecoder("utf-8", { fatal: true }).decode(await this.readFile(path, options));
    }
    async writeFile(path, data, options = {}) {
        const session = this.#session;
        // Checked before the file is truncated.
        if (typeof data === "string")
            throw new TypeError("for text, use writeTextFile()");
        options.signal?.throwIfAborted();
        let flags = O.WRONLY | O.CLOEXEC;
        if (options.create ?? true)
            flags |= O.CREAT;
        if (options.createNew)
            flags |= O.CREAT | O.EXCL;
        if (options.append)
            flags |= O.APPEND;
        else
            flags |= O.TRUNC;
        await closing(await openat(session, path, flags, options.mode ?? 0o666), async (fd) => {
            const reader = byte_stream(data).getReader();
            let remove_abort = () => { };
            try {
                if (options.signal) {
                    const abort = () => {
                        void reader.cancel(options.signal?.reason).catch(() => { });
                    };
                    options.signal.addEventListener("abort", abort, { once: true });
                    remove_abort = () => options.signal?.removeEventListener("abort", abort);
                    if (options.signal.aborted)
                        abort();
                }
                for (;;) {
                    options.signal?.throwIfAborted();
                    const { value, done } = await reader.read();
                    if (done)
                        break;
                    await write_all(fd, value, options.signal);
                }
                // A cancelled reader resolves `done`; ensure abort still rejects.
                options.signal?.throwIfAborted();
            }
            catch (error) {
                await reader.cancel(error).catch(() => { });
                options.signal?.throwIfAborted();
                throw error;
            }
            finally {
                remove_abort();
                reader.releaseLock();
            }
        });
    }
    writeTextFile(path, data, options = {}) {
        const bytes = typeof data === "string"
            ? new TextEncoder().encode(data)
            : data.pipeThrough(new TextEncoderStream());
        return this.writeFile(path, bytes, options);
    }
    async *readDir(path) {
        const session = this.#session;
        const fd = await openat(session, path, O.RDONLY | O.DIRECTORY | O.CLOEXEC, 0);
        let failure;
        try {
            for (;;) {
                const buffer = await getdents64(fd, CHUNK);
                if (buffer.byteLength === 0)
                    break;
                for (const { name, dtype } of parse_dirents(buffer)) {
                    yield {
                        name,
                        isFile: dtype === DT.REG,
                        isDirectory: dtype === DT.DIR,
                        isSymlink: dtype === DT.LNK,
                    };
                }
            }
        }
        catch (error) {
            failure = { error };
            throw error;
        }
        finally {
            await close_after(fd, failure);
        }
    }
    async stat(path) {
        return statToInfo(await fstatat64(this.#session, path, 0));
    }
    async lstat(path) {
        return statToInfo(await fstatat64(this.#session, path, AT.SYMLINK_NOFOLLOW));
    }
    async mkdir(path, options = {}) {
        const session = this.#session;
        const mode = options.mode ?? 0o777;
        if (!options.recursive) {
            await mkdirat(session, path, mode);
            return;
        }
        for (const prefix of prefixes(path)) {
            try {
                await mkdirat(session, prefix, mode);
            }
            catch (error) {
                if (!(error instanceof SystemError && error.code === "EEXIST"))
                    throw error;
                const info = await fstatat64(session, prefix, 0);
                if (!statToInfo(info).isDirectory) {
                    throw new SystemError(E.NOTDIR);
                }
            }
        }
    }
    async remove(path, options = {}) {
        if (options.recursive)
            return this.#remove_recursive(path);
        await this.#unlink(this.#session, path);
    }
    async #unlink(session, path) {
        try {
            await unlinkat(session, path, 0);
        }
        catch (error) {
            if (!(error instanceof SystemError && (error.code === "EISDIR" || error.code === "EPERM")))
                throw error;
            await unlinkat(session, path, AT.REMOVEDIR);
        }
    }
    async #remove_recursive(path) {
        const info = await this.lstat(path);
        const session = this.#session;
        if (!info.isDirectory) {
            await this.#unlink(session, path);
            return;
        }
        const names = [];
        for await (const entry of this.readDir(path))
            names.push(entry.name);
        for (const name of names)
            await this.#remove_recursive(`${path}/${name}`);
        await unlinkat(session, path, AT.REMOVEDIR);
    }
    async rename(from, to) {
        await renameat(this.#session, from, to);
    }
    async copyFile(from, to) {
        const session = this.#session;
        const src = await this.stat(from);
        let dst = null;
        try {
            dst = await this.stat(to);
        }
        catch (error) {
            if (!(error instanceof SystemError && error.code === "ENOENT"))
                throw error;
        }
        if (dst && dst.dev === src.dev && dst.ino === src.ino) {
            throw new SystemError(E.INVAL);
        }
        await closing(await openat(session, from, O.RDONLY | O.CLOEXEC, 0), async (src_fd) => {
            await closing(await openat(session, to, O.WRONLY | O.CREAT | O.CLOEXEC, 0o666), async (dst_fd) => {
                await ftruncate64(dst_fd, 0n);
                for (;;) {
                    const data = await read(src_fd, CHUNK);
                    if (data.byteLength === 0)
                        break;
                    await write_all(dst_fd, data);
                }
            });
        });
    }
    async realPath(path) {
        const session = this.#session;
        return await closing(await openat(session, path, O.PATH | O.CLOEXEC, 0), async (fd) => {
            const target = await readlinkat(session, `/proc/self/fd/${fd.fd}`, 4096);
            return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(target);
        });
    }
    async readLink(path) {
        const target = await readlinkat(this.#session, path, 4096);
        if (target.byteLength === 4096)
            throw new SystemError(E.NAMETOOLONG);
        return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(target);
    }
    async symlink(target, path) {
        await symlinkat(this.#session, target, path);
    }
    async chmod(path, mode) {
        await fchmodat(this.#session, path, mode);
    }
    async chown(path, uid, gid) {
        await fchownat(this.#session, path, uid, gid);
    }
    async truncate(path, length = 0) {
        const session = this.#session;
        await closing(await openat(session, path, O.WRONLY | O.CLOEXEC, 0), async (fd) => {
            await ftruncate64(fd, BigInt(length));
        });
    }
    async open(path, options = {}) {
        const session = this.#session;
        const flags = openFlags(options) | O.CLOEXEC;
        return new FsFile(await openat(session, path, flags, options.mode ?? 0o666));
    }
    async spawn(argv, options = {}) {
        if (!Array.isArray(argv) || !argv.length) {
            throw new TypeError('spawn argv must be an array such as ["ls", "-l"]');
        }
        const stdio = stdio_of(options);
        const { signal } = options;
        signal?.throwIfAborted();
        const session = this.#session;
        const environment = options.clearEnv
            ? (options.env ?? {})
            : { PATH: DEFAULT_PATH, HOME: "/root", TMPDIR: "/tmp", ...options.env };
        const env = Object.entries(environment).map(([key, value]) => `${key}=${value}`);
        const cwd = options.cwd ?? "/";
        const terminal = options.terminal === true ? { rows: 24, columns: 80 } : options.terminal;
        const spawned = terminal
            ? await spawn_terminal(session, argv, cwd, env, terminal)
            : await spawn_stdio(session, argv, cwd, env, stdio);
        return new ChildProcess({ session, ...spawned, signal });
    }
}
export function create_guest_client(session) {
    const client = new GuestClient(session);
    return {
        open_directory_in: client.open_directory_in.bind(client),
        fs: {
            readFile: client.readFile.bind(client),
            readTextFile: client.readTextFile.bind(client),
            writeFile: client.writeFile.bind(client),
            writeTextFile: client.writeTextFile.bind(client),
            readDir: client.readDir.bind(client),
            stat: client.stat.bind(client),
            lstat: client.lstat.bind(client),
            mkdir: client.mkdir.bind(client),
            remove: client.remove.bind(client),
            rename: client.rename.bind(client),
            copyFile: client.copyFile.bind(client),
            realPath: client.realPath.bind(client),
            readLink: client.readLink.bind(client),
            symlink: client.symlink.bind(client),
            chmod: client.chmod.bind(client),
            chown: client.chown.bind(client),
            truncate: client.truncate.bind(client),
            sync: client.sync.bind(client),
            open: client.open.bind(client),
        },
        spawn: client.spawn.bind(client),
        mount: client.mount.bind(client),
        unmount: client.unmount.bind(client),
    };
}
