// SPDX-License-Identifier: MIT
import { vsockDevice } from "../devices/index.js";
import { MountFlags, ProtocolError, SIG, UnmountFlags } from "./abi.js";
import { GuestSession } from "./conn.js";
import { chdir, pivot_root, signal_init } from "./syscalls.js";
import { create_guest_client, byte_stream, } from "./client.js";
import { check_agent_initramfs } from "./agent-initramfs.js";
import { platform } from "../internal/asset.js";
import { link_disks } from "./disks.js";
import { closing } from "../internal/disposal.js";
let agent_initramfs;
async function read_agent_initramfs() {
    const url = new URL("../../../lib-495-locks/assets/agent.cpio", import.meta.url);
    const asset = await platform.load_asset(url);
    check_agent_initramfs(url, asset);
    return asset.bytes;
}
function load_agent_initramfs() {
    if (!agent_initramfs) {
        agent_initramfs = read_agent_initramfs();
        // A failed load must not poison later machines.
        agent_initramfs.catch(() => (agent_initramfs = undefined));
    }
    return agent_initramfs;
}
async function collect(stream) {
    return new Uint8Array(await new Response(stream).arrayBuffer());
}
/** Names shells and scripts use for a process's own files, which devtmpfs lacks. */
const STANDARD_FILES = [
    ["/dev/fd", "/proc/self/fd"],
    ["/dev/stdin", "/proc/self/fd/0"],
    ["/dev/stdout", "/proc/self/fd/1"],
    ["/dev/stderr", "/proc/self/fd/2"],
];
async function connect_session(vsock, exited) {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(new Error("guest agent did not become ready")), 30_000);
    const signal = AbortSignal.any([exited, stop.signal]);
    try {
        for (;;) {
            signal.throwIfAborted();
            try {
                return await GuestSession.connect(vsock, { signal, timeoutMs: 1000 });
            }
            catch (error) {
                signal.throwIfAborted();
                if (error instanceof ProtocolError)
                    throw error;
                // The kernel may still be booting or the previous session tearing down.
                await new Promise((resolve) => setTimeout(resolve, 25));
            }
        }
    }
    finally {
        clearTimeout(timer);
    }
}
/** Include this record in bootMachine's devices. Pass an existing vsock to share it. */
export function guestAgent(vsock = vsockDevice()) {
    // Observe exit once, even across many connections to the same boot.
    const exited = new AbortController();
    let owner;
    let active;
    let connecting = false;
    async function connect(machine) {
        if (connecting || (active && !active.dead))
            throw new Error("guest session already active");
        if (!owner) {
            owner = machine;
            void machine.exited.then((exit) => exited.abort(exit.reason === "crash"
                ? exit.error
                : new Error(`machine ended (${exit.reason}) before guest agent became ready`)));
        }
        else if (owner !== machine) {
            throw new Error("guest agent belongs to another machine");
        }
        connecting = true;
        try {
            active = await connect_session(vsock, exited.signal);
            return guest_session(active, machine);
        }
        finally {
            connecting = false;
        }
    }
    return {
        virtio: vsock.virtio,
        vsock,
        initramfs: [load_agent_initramfs()],
        connect,
        async init(machine) {
            const guest = await connect(machine);
            const mounted = [];
            try {
                for (const [type, path] of [
                    ["proc", "/proc"],
                    ["sysfs", "/sys"],
                    ["devpts", "/dev/pts"],
                ]) {
                    await guest.fs.mkdir(path, { recursive: true });
                    await guest.mount(type, path, { type });
                    mounted.push(path);
                }
                await link_disks(guest.fs);
                for (const [path, target] of STANDARD_FILES)
                    await guest.fs.symlink(target, path);
                return guest;
            }
            catch (error) {
                for (const path of mounted.reverse())
                    await guest.unmount(path).catch(() => { });
                guest.disconnect();
                throw error;
            }
        },
    };
}
/** The longest delay a timer takes, 24 days. It fires at once for a longer one. */
const MAX_TIMER_MS = 2 ** 31 - 1;
async function enter_root(session, client, path) {
    // Move proc last. Until then /proc/self/fd lets mount follow exactly the
    // directory openat2 resolved relative to the new root, including symlinks.
    const moved = [];
    try {
        for (const from of ["/dev", "/sys", "/proc"]) {
            await closing(await client.open_directory_in(path, from), async (directory) => {
                const target = `/proc/self/fd/${directory.fd}`;
                const to = await client.fs.readLink(target);
                await client.mount(from, target, { flags: MountFlags.MOVE });
                moved.push({ from, to });
            });
        }
        await chdir(session, path);
        await pivot_root(session, ".", ".");
    }
    catch (error) {
        await chdir(session, "/").catch(() => { });
        for (const { from, to } of moved.reverse()) {
            await client.mount(to, from, { flags: MountFlags.MOVE }).catch(() => { });
        }
        throw error;
    }
    // pivot_root stacked the old root on our cwd. Detach it before leaving it.
    try {
        await client.unmount(".", { flags: UnmountFlags.DETACH });
    }
    finally {
        await chdir(session, "/");
    }
}
function guest_session(session, machine) {
    const client = create_guest_client(session);
    let entering = false;
    let power;
    async function request(signal, { timeoutMs = 30_000 } = {}) {
        // Serialize competing requests. A failed send leaves PID 1 available.
        while (power) {
            const exit = await power.catch(() => undefined);
            if (exit)
                return exit;
        }
        const send = async () => {
            if (!(await signal_init(session, signal)))
                throw new Error("could not signal guest init");
            return machine.exited;
        };
        const timer = timeoutMs > MAX_TIMER_MS ? undefined : setTimeout(() => void machine.close(), timeoutMs);
        try {
            power = Promise.race([machine.exited, send()]);
            return await power;
        }
        finally {
            power = undefined;
            clearTimeout(timer);
        }
    }
    return {
        disconnect: () => session.close(),
        shutdown: (options) => request(SIG.USR2, options),
        reboot: (options) => request(SIG.TERM, options),
        async enterRoot(path) {
            if (entering)
                throw new Error("already entering a root");
            entering = true;
            try {
                await enter_root(session, client, path);
            }
            finally {
                entering = false;
            }
        },
        fs: client.fs,
        spawn: client.spawn,
        mount: client.mount,
        unmount: client.unmount,
        async run(argv, options = {}) {
            const { input, ...spawn_options } = options;
            if (input !== undefined && spawn_options.stdio && spawn_options.stdio[0] !== "pipe") {
                throw new TypeError("run `input` needs standard input to be a pipe");
            }
            // Taken before the command starts, so an input that can't be read,
            // such as a locked stream, fails run() before there is a process.
            const reader = input === undefined
                ? undefined
                : byte_stream(typeof input === "string" ? new TextEncoder().encode(input) : input).getReader();
            let child;
            try {
                child = await client.spawn(argv, spawn_options);
            }
            catch (error) {
                // The input was never read, so it is left as it was.
                reader?.releaseLock();
                throw error;
            }
            // Feeding stops once the command has exited and its output has ended,
            // so an input stream that never ends can't hold up the result.
            const stop = new AbortController();
            // Settles with `value`, or with "stopped" once run() stops feeding. The
            // stop listener goes as soon as `value` settles, so a long input
            // doesn't collect one per chunk.
            const until_stopped = (value) => new Promise((resolve, reject) => {
                if (stop.signal.aborted) {
                    // Nobody will look at `value` now, but its failure is no
                    // unhandled rejection.
                    value.catch(() => { });
                    return resolve("stopped");
                }
                const stopped = () => resolve("stopped");
                stop.signal.addEventListener("abort", stopped, { once: true });
                value
                    .finally(() => stop.signal.removeEventListener("abort", stopped))
                    .then(resolve, reject);
            });
            let input_error;
            const feed = async () => {
                if (!reader)
                    return void (await until_stopped(child.stdin.close()));
                const writer = child.stdin.getWriter();
                try {
                    for (;;) {
                        const next = await until_stopped(reader.read());
                        if (next === "stopped")
                            return;
                        if (next.done)
                            break;
                        // A command that exits without reading all of it closes the pipe,
                        // which is no failure of run().
                        const written = writer.write(next.value).then(() => true, () => false);
                        if ((await until_stopped(written)) !== true)
                            return;
                    }
                }
                catch (error) {
                    // The input itself failed. Its end still reaches the command as
                    // EOF, and run() reports the error once the command has finished.
                    input_error = { error };
                }
                finally {
                    // Cancelled and unlocked by the time run() returns, without
                    // waiting on the source's own cancel.
                    void reader.cancel().catch(() => { });
                    reader.releaseLock();
                }
                await until_stopped(writer.close().catch(() => { }));
            };
            // Awaited only once the command has finished: a guest that powers off
            // meanwhile must not leave its rejection unhandled. The stop below
            // ends the feed at once, so the wait is short.
            const feeding = feed();
            feeding.catch(() => { });
            let result;
            try {
                const [status, stdout, stderr] = await Promise.all([
                    child.status,
                    collect(child.stdout),
                    collect(child.stderr),
                ]);
                result = { status, stdout, stderr };
            }
            finally {
                stop.abort();
                await feeding.catch(() => { });
                // Cancelling the poller's pending writes also releases stdin when
                // a descendant kept the read end open without consuming it.
                await child.close().catch(() => { });
            }
            if (input_error)
                throw input_error.error;
            return result;
        },
    };
}
