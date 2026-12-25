// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import { type Artifact, build, type BuildOptions } from "../../src/build/index.ts";
import {
  type FileSystem,
  type Guest,
  guestAgent,
  MountFlags,
  type RunOptions,
  type RunResult,
} from "../../src/guest/index.ts";
import {
  blockDevice,
  consoleDevice,
  entropyDevice,
  type VsockDevice,
} from "../../src/devices/index.ts";
import { bootMachine, type Device, type Machine } from "../../src/machine/index.ts";
import { mount_overlay } from "../../src/internal/overlay.ts";

export interface System {
  readonly machine: Machine;
  readonly fs: FileSystem;
  readonly vsock: VsockDevice;
  run(argv: readonly string[], options?: RunOptions): Promise<RunResult>;
  spawn: Guest["spawn"];
  /** Runs a command, which must succeed and write no errors, and returns its output. */
  text(argv: readonly string[]): Promise<string>;
  /** Runs a `sh -e` script, which must succeed, and returns its output. */
  sh(script: string): Promise<string>;
  /** Waits for a server to listen on a TCP port. */
  listening(port: number): Promise<void>;
}

const decoder = new TextDecoder();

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
  { cpus = 1, devices = [] }: { cpus?: number; devices?: readonly Device[] } = {},
): Promise<System> {
  const disk = await (await build(root, options)).disk();
  const agent = guestAgent();
  const messages: string[] = [];
  const machine = await bootMachine({
    cpus,
    devices: [
      agent,
      entropyDevice(),
      blockDevice(disk),
      ...devices,
      consoleDevice(
        null,
        new WritableStream({ write: (chunk) => void messages.push(decoder.decode(chunk)) }),
      ),
    ],
  });
  t.after(async () => {
    await machine.close();
    const exit = await machine.exited;
    if (exit.reason === "crash") {
      const log = messages.join("").slice(-4096);
      throw new Error(`the machine failed: ${exit.error}\n${log}`);
    }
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
    machine,
    fs: guest.fs,
    vsock: agent.vsock,
    run: guest.run,
    spawn: guest.spawn,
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
