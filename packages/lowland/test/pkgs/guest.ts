// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import { type Artifact, build, type BuildOptions, select, tree } from "../../src/build/index.ts";
import {
  type CommandStatus,
  type ExecOptions,
  type FileSystem,
  type Guest,
  guestAgent,
  MountFlags,
  type RunResult,
  type Signal,
} from "../../src/guest/index.ts";
import {
  blockDevice,
  bootMachine,
  consoleDevice,
  type Device,
  entropyDevice,
  type Machine,
  type VsockDevice,
} from "../../src/machine/index.ts";
import type { Network, NetworkAttachment } from "../../src/network/index.ts";
import { mount_overlay } from "../../src/internal/overlay.ts";
import { shell } from "../../src/pkgs/lib/index.ts";

export interface TerminalSize {
  readonly rows: number;
  readonly columns: number;
}

export interface SpawnOptions extends ExecOptions {
  /** What the process's standard descriptors are. Pipes by default. */
  readonly stdio?: readonly ["pipe" | "null", "pipe" | "null", "pipe" | "null"];
  /** Runs it on a terminal of this size, 80 by 24 by default. */
  readonly terminal?: boolean | TerminalSize;
}

export interface Child {
  readonly pid: number;
  readonly stdin: WritableStream<Uint8Array>;
  /** On a terminal, everything it shows. */
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  readonly status: Promise<CommandStatus>;
  kill(signal?: Signal): Promise<void>;
  /** Kills it if it still runs, and waits for it to end. */
  close(): Promise<void>;
  /** Resizes its terminal. */
  resize(size: TerminalSize): Promise<void>;
}

export interface System {
  /** Its place on the network it was booted with. */
  readonly network?: NetworkAttachment;
  readonly machine: Machine;
  readonly fs: FileSystem;
  readonly vsock: VsockDevice;
  run(argv: readonly string[], options?: ExecOptions): Promise<RunResult>;
  spawn(argv: readonly string[], options?: SpawnOptions): Promise<Child>;
  /** Runs a command, which must succeed and write no errors, and returns its output. */
  text(argv: readonly string[]): Promise<string>;
  /** Runs a `sh -e` script, which must succeed, and returns its output. */
  sh(script: string): Promise<string>;
  /** Waits for a server to listen on a TCP port. */
  listening(port: number): Promise<void>;
}

/** How many processes can have a terminal at a time. */
const TERMINALS = 2;
/** A BusyBox for these helpers, out of the way of what a test installs. */
const HELPER = "/.test/busybox";
const helper = select(shell, "/usr/bin/busybox");
const decoder = new TextDecoder();

// The guest API can't make terminals yet, so each is a console device that
// nothing else uses.
class Terminal {
  readonly device;
  readonly #path: string;
  readonly #input = new TransformStream<Uint8Array, Uint8Array>();
  #show = (_: Uint8Array) => {};
  #busy = false;

  constructor(index: number) {
    this.#path = `/dev/hvc${index}`;
    this.device = consoleDevice(
      this.#input.readable,
      new WritableStream({ write: (chunk) => this.#show(chunk) }),
    );
  }

  get busy() {
    return this.#busy;
  }

  async spawn(
    guest: Guest,
    argv: readonly string[],
    options: ExecOptions,
    size: TerminalSize,
  ): Promise<Child> {
    this.#busy = true;
    const shown = new TransformStream<Uint8Array, Uint8Array>(
      undefined,
      undefined,
      new CountQueuingStrategy({ highWaterMark: Infinity }),
    );
    const output = shown.writable.getWriter();
    const ended = Promise.withResolvers<void>();
    this.#show = (chunk) => {
      // A program shows no NUL. finish() writes one after it.
      const end = chunk.indexOf(0);
      if (end !== 0) void output.write(end < 0 ? chunk : chunk.subarray(0, end));
      if (end >= 0) ended.resolve();
    };
    await this.device.resize(size.columns, size.rows);
    const script = `exec <${this.#path} >${this.#path} 2>&1
until [ "$(${HELPER} stty size)" = "${size.rows} ${size.columns}" ]; do ${HELPER} usleep 1000; done
${HELPER} stty sane
exec "$@"`;
    const child = await guest.exec(
      [HELPER, "setsid", "-c", HELPER, "sh", "-c", script, "sh", ...argv],
      options,
    );
    const finish = async () => {
      const status = await child.status;
      await guest.run([HELPER, "sh", "-c", `printf '\\000' >${this.#path}`]);
      await ended.promise;
      await output.close();
      this.#show = () => {};
      this.#busy = false;
      return status;
    };
    const status = finish();
    status.catch(() => {});
    const input = this.#input.writable;
    return {
      pid: child.pid,
      stdin: new WritableStream({
        async write(chunk) {
          const writer = input.getWriter();
          await writer.write(chunk).finally(() => writer.releaseLock());
        },
      }),
      stdout: shown.readable,
      stderr: child.stderr,
      status,
      kill: (signal) => child.kill(signal),
      async close() {
        await child.close();
        await status;
      },
      resize: async ({ rows, columns }) => this.device.resize(columns, rows),
    };
  }
}

/**
 * Boots a tree, such as `lib.install(busybox(), sed())`, for a package's
 * tests: only what is in it is there, under a writable layer the test has to
 * itself. `options` are the test's `fixture(t).options`. Further devices
 * follow the root, so the first disk is `/dev/vdb`.
 */
export async function boot(
  t: TestContext,
  root: Artifact,
  options: BuildOptions,
  {
    cpus = 1,
    devices = [],
    network,
  }: { cpus?: number; devices?: readonly Device[]; network?: Network } = {},
): Promise<System> {
  const disk = await (await build(tree({ "/": root, [HELPER]: helper }), options)).disk();
  const agent = guestAgent();
  const attachment = network?.attach(agent);
  const terminals = Array.from({ length: TERMINALS }, (_, i) => new Terminal(i + 1));
  const messages: string[] = [];
  const machine = await bootMachine({
    cpus,
    plugins: [
      agent,
      entropyDevice(),
      blockDevice(disk),
      ...devices,
      ...(attachment ? [attachment] : []),
      consoleDevice(
        null,
        new WritableStream({ write: (chunk) => void messages.push(decoder.decode(chunk)) }),
      ),
      ...terminals.map(({ device }) => device),
    ],
  });
  t.after(async () => {
    machine.close();
    await machine.closed.catch((error) => {
      throw new Error(`the machine failed: ${error.message}\n${messages.join("").slice(-4096)}`);
    });
  });
  const guest = await agent.init(machine, { signal: t.signal });
  await guest.fs.mkdir("/lower");
  await guest.mount("/dev/vda", "/lower", { type: "erofs", flags: MountFlags.RDONLY });
  await mount_overlay(guest, "/system", ["/lower"], "/rw");
  for (const name of ["dev", "proc", "run", "sys", "tmp"])
    await guest.fs.mkdir(`/system/${name}`, { recursive: true });
  await guest.mount("tmpfs", "/system/run", { type: "tmpfs", data: "mode=0755" });
  await guest.mount("tmpfs", "/system/tmp", { type: "tmpfs", data: "mode=1777" });
  await guest.enterRoot("/system");

  const run = async (argv: readonly string[], name: string) => {
    const { status, stdout, stderr } = await guest.run(argv, { cwd: "/tmp" });
    const output = decoder.decode(stdout);
    const errors = decoder.decode(stderr);
    const how = status.signal === null ? `exited ${status.code}` : `died of ${status.signal}`;
    assert.ok(status.success, `${name} ${how}\n${output}${errors}`);
    return { output, errors };
  };
  return {
    network: attachment,
    machine,
    fs: guest.fs,
    vsock: agent.vsock,
    run: guest.run,
    async spawn(argv, { stdio = ["pipe", "pipe", "pipe"], terminal = false, ...rest } = {}) {
      if (terminal) {
        const free = terminals.find(({ busy }) => !busy);
        assert.ok(free, `a test can have ${TERMINALS} terminals at a time`);
        return free.spawn(
          guest,
          argv,
          rest,
          terminal === true ? { rows: 24, columns: 80 } : terminal,
        );
      }
      const child = await guest.exec(argv, rest);
      if (stdio[0] === "null") await child.stdin.close();
      if (stdio[1] === "null") child.stdout.pipeTo(new WritableStream()).catch(() => {});
      if (stdio[2] === "null") child.stderr.pipeTo(new WritableStream()).catch(() => {});
      return Object.assign(child, {
        async resize() {
          throw new Error("the process has no terminal");
        },
      });
    },
    async text(argv) {
      const { output, errors } = await run(argv, argv.join(" "));
      assert.equal(errors, "", argv.join(" "));
      return output;
    },
    async sh(script) {
      return (await run(["sh", "-ec", script], "script")).output;
    },
    async listening(port) {
      const address = `:${port.toString(16).toUpperCase().padStart(4, "0")}`;
      for (;;) {
        // Each line has a number, the local and remote addresses, and the state.
        const sockets = await guest.fs.readTextFile("/proc/net/tcp");
        const fields = sockets.split("\n").map((line) => line.trim().split(/\s+/));
        if (fields.some(([, local, , state]) => local?.endsWith(address) && state === "0A")) return;
        t.signal.throwIfAborted();
        await setTimeout(50);
      }
    },
  };
}
