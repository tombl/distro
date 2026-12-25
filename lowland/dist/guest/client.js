// The public API, composed entirely from the syscall table.
// Every operation here reads like the C it replaces; errno-based control
// flow catches SystemError, because exceptions are the errno channel.
var __addDisposableResource = (this && this.__addDisposableResource) || function (env, value, async) {
    if (value !== null && value !== void 0) {
        if (typeof value !== "object" && typeof value !== "function") throw new TypeError("Object expected.");
        var dispose, inner;
        if (async) {
            if (!Symbol.asyncDispose) throw new TypeError("Symbol.asyncDispose is not defined.");
            dispose = value[Symbol.asyncDispose];
        }
        if (dispose === void 0) {
            if (!Symbol.dispose) throw new TypeError("Symbol.dispose is not defined.");
            dispose = value[Symbol.dispose];
            if (async) inner = dispose;
        }
        if (typeof dispose !== "function") throw new TypeError("Object not disposable.");
        if (inner) dispose = function() { try { inner.call(this); } catch (e) { return Promise.reject(e); } };
        env.stack.push({ value: value, dispose: dispose, async: async });
    }
    else if (async) {
        env.stack.push({ async: true });
    }
    return value;
};
var __disposeResources = (this && this.__disposeResources) || (function (SuppressedError) {
    return function (env) {
        function fail(e) {
            env.error = env.hasError ? new SuppressedError(e, env.error, "An error was suppressed during disposal.") : e;
            env.hasError = true;
        }
        var r, s = 0;
        function next() {
            while (r = env.stack.pop()) {
                try {
                    if (!r.async && s === 1) return s = 0, env.stack.push(r), Promise.resolve().then(next);
                    if (r.dispose) {
                        var result = r.dispose.call(r.value);
                        if (r.async) return s |= 2, Promise.resolve(result).then(next, function(e) { fail(e); return next(); });
                    }
                    else s |= 1;
                }
                catch (e) {
                    fail(e);
                }
            }
            if (s === 1) return env.hasError ? Promise.reject(env.error) : Promise.resolve();
            if (env.hasError) throw env.error;
        }
        return next();
    };
})(typeof SuppressedError === "function" ? SuppressedError : function (error, suppressed, message) {
    var e = new Error(message);
    return e.name = "SuppressedError", e.error = error, e.suppressed = suppressed, e;
});
import { AT, DT, E, O, parse_dirents, SystemError } from "./abi.js";
import { GuestSession } from "./conn.js";
import { CHUNK, fchmodat, fchownat, fstatat64, ftruncate64, getdents64, getpid, mkdirat, mount, openat, read, readlinkat, renameat, spawn, symlinkat, unlinkat, umount2, write, } from "./syscalls.js";
import { FsFile, open_flags, stat_to_info, } from "./file.js";
import { ChildProcess } from "./process.js";
// A process may hold up to four blocked lanes (reap, stdout, stderr, one
// stdin write), so this cap keeps worst-case process traffic to half the
// 64-lane pool and everything else - notably the kill that unblocks a stuck
// pipe read - can always get a lane.
const MAX_PROCESSES = 8;
function byte_stream(data) {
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
    #session = null;
    #processes = 0;
    #process_waiters = [];
    #vsock;
    constructor(vsock) {
        this.#vsock = vsock;
    }
    // Lazy, memoized connect; cleared on failure so the next call retries. This
    // is what machine.ts's readiness loop depends on.
    #connect(timeout_ms) {
        if (!this.#session) {
            const attempt = GuestSession.connect(this.#vsock, timeout_ms !== undefined ? { timeoutMs: timeout_ms } : undefined).catch((error) => {
                if (this.#session === attempt)
                    this.#session = null;
                throw error;
            });
            this.#session = attempt;
        }
        return this.#session;
    }
    async ping(timeout_ms = 5000) {
        await getpid(await this.#connect(timeout_ms));
    }
    async mount(source, target, options = {}) {
        await mount(await this.#connect(), source, target, options.type ?? null, options.flags ?? 0, options.data ?? null);
    }
    async unmount(target, options = {}) {
        await umount2(await this.#connect(), target, options.flags ?? 0);
    }
    async readFile(path, options = {}) {
        const env_1 = { stack: [], error: void 0, hasError: false };
        try {
            const session = await this.#connect();
            options.signal?.throwIfAborted();
            const fd = __addDisposableResource(env_1, await openat(session, path, O.RDONLY | O.CLOEXEC, 0), true);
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
        }
        catch (e_1) {
            env_1.error = e_1;
            env_1.hasError = true;
        }
        finally {
            const result_1 = __disposeResources(env_1);
            if (result_1)
                await result_1;
        }
    }
    async readTextFile(path, options = {}) {
        return new TextDecoder("utf-8", { fatal: true }).decode(await this.readFile(path, options));
    }
    async writeFile(path, data, options = {}) {
        const env_2 = { stack: [], error: void 0, hasError: false };
        try {
            const session = await this.#connect();
            options.signal?.throwIfAborted();
            let flags = O.WRONLY;
            if (options.create ?? true)
                flags |= O.CREAT;
            if (options.createNew)
                flags |= O.CREAT | O.EXCL;
            if (options.append)
                flags |= O.APPEND;
            else
                flags |= O.TRUNC;
            const fd = __addDisposableResource(env_2, await openat(session, path, flags, options.mode ?? 0o666), true);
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
        }
        catch (e_2) {
            env_2.error = e_2;
            env_2.hasError = true;
        }
        finally {
            const result_2 = __disposeResources(env_2);
            if (result_2)
                await result_2;
        }
    }
    writeTextFile(path, data, options = {}) {
        const bytes = typeof data === "string"
            ? new TextEncoder().encode(data)
            : data.pipeThrough(new TextEncoderStream());
        return this.writeFile(path, bytes, options);
    }
    async *readDir(path) {
        const env_3 = { stack: [], error: void 0, hasError: false };
        try {
            const session = await this.#connect();
            const fd = __addDisposableResource(env_3, await openat(session, path, O.RDONLY | O.DIRECTORY | O.CLOEXEC, 0), true);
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
        catch (e_3) {
            env_3.error = e_3;
            env_3.hasError = true;
        }
        finally {
            const result_3 = __disposeResources(env_3);
            if (result_3)
                await result_3;
        }
    }
    async stat(path) {
        return stat_to_info(await fstatat64(await this.#connect(), path, 0));
    }
    async lstat(path) {
        return stat_to_info(await fstatat64(await this.#connect(), path, AT.SYMLINK_NOFOLLOW));
    }
    async mkdir(path, options = {}) {
        const session = await this.#connect();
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
                if (!stat_to_info(info).isDirectory) {
                    throw new SystemError(E.NOTDIR);
                }
            }
        }
    }
    async remove(path, options = {}) {
        if (options.recursive)
            return this.#remove_recursive(path);
        await this.#unlink(await this.#connect(), path);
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
        const session = await this.#connect();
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
        await renameat(await this.#connect(), from, to);
    }
    async copyFile(from, to) {
        const env_4 = { stack: [], error: void 0, hasError: false };
        try {
            const session = await this.#connect();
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
            const src_fd = __addDisposableResource(env_4, await openat(session, from, O.RDONLY, 0), true);
            const dst_fd = __addDisposableResource(env_4, await openat(session, to, O.WRONLY | O.CREAT, 0o666), true);
            await ftruncate64(dst_fd, 0n);
            for (;;) {
                const data = await read(src_fd, CHUNK);
                if (data.byteLength === 0)
                    break;
                await write_all(dst_fd, data);
            }
        }
        catch (e_4) {
            env_4.error = e_4;
            env_4.hasError = true;
        }
        finally {
            const result_4 = __disposeResources(env_4);
            if (result_4)
                await result_4;
        }
    }
    async realPath(path) {
        const env_5 = { stack: [], error: void 0, hasError: false };
        try {
            const session = await this.#connect();
            const fd = __addDisposableResource(env_5, await openat(session, path, O.PATH | O.CLOEXEC, 0), true);
            const target = await readlinkat(session, `/proc/self/fd/${fd.fd}`, 4096);
            return new TextDecoder("utf-8", { fatal: true }).decode(target);
        }
        catch (e_5) {
            env_5.error = e_5;
            env_5.hasError = true;
        }
        finally {
            const result_5 = __disposeResources(env_5);
            if (result_5)
                await result_5;
        }
    }
    async readLink(path) {
        const target = await readlinkat(await this.#connect(), path, 4096);
        if (target.byteLength === 4096)
            throw new SystemError(E.NAMETOOLONG);
        return new TextDecoder("utf-8", { fatal: true }).decode(target);
    }
    async symlink(target, path) {
        await symlinkat(await this.#connect(), target, path);
    }
    async chmod(path, mode) {
        await fchmodat(await this.#connect(), path, mode);
    }
    async chown(path, uid, gid) {
        await fchownat(await this.#connect(), path, uid, gid);
    }
    async truncate(path, length = 0) {
        const env_6 = { stack: [], error: void 0, hasError: false };
        try {
            const session = await this.#connect();
            const fd = __addDisposableResource(env_6, await openat(session, path, O.WRONLY, 0), true);
            await ftruncate64(fd, BigInt(length));
        }
        catch (e_6) {
            env_6.error = e_6;
            env_6.hasError = true;
        }
        finally {
            const result_6 = __disposeResources(env_6);
            if (result_6)
                await result_6;
        }
    }
    async open(path, options = {}) {
        const session = await this.#connect();
        return new FsFile(await openat(session, path, open_flags(options), options.mode ?? 0o666));
    }
    #acquire_process_slot() {
        let released = false;
        const release = () => {
            if (released)
                return;
            released = true;
            const waiter = this.#process_waiters.shift();
            if (waiter)
                waiter();
            else
                this.#processes--;
        };
        if (this.#processes < MAX_PROCESSES) {
            this.#processes++;
            return Promise.resolve(release);
        }
        return new Promise((resolve) => this.#process_waiters.push(() => resolve(release)));
    }
    async exec(argv, options = {}) {
        if (!argv.length)
            throw new TypeError("exec argv must not be empty");
        options.signal?.throwIfAborted();
        const session = await this.#connect();
        options.signal?.throwIfAborted();
        const environment = {
            PATH: "/bin:/usr/bin:/sbin:/usr/sbin",
            HOME: "/root",
            TMPDIR: "/tmp",
            ...options.env,
        };
        const env = Object.entries(environment).map(([key, value]) => `${key}=${value}`);
        const release = await this.#acquire_process_slot();
        try {
            const spawned = await spawn(session, argv, options.cwd ?? "/tmp", env);
            return new ChildProcess({
                session,
                ...spawned,
                signal: options.signal,
                release,
            });
        }
        catch (error) {
            release();
            throw error;
        }
    }
}
export function create_guest_client(vsock) {
    const client = new GuestClient(vsock);
    return {
        ping: client.ping.bind(client),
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
            open: client.open.bind(client),
        },
        exec: client.exec.bind(client),
        mount: client.mount.bind(client),
        unmount: client.unmount.bind(client),
    };
}
