// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import { type Artifact, build, type BuildOptions } from "../../src/build/index.ts";
import { type Guest, guestAgent, MountFlags } from "../../src/guest/index.ts";
import { mount_overlay } from "../../src/internal/overlay.ts";
import { blockDevice, entropyDevice, type VsockDevice } from "../../src/devices/index.ts";
import { bootMachine, type Device, type Machine } from "../../src/machine/index.ts";

export interface System extends Guest {
  readonly machine: Machine;
  readonly vsock: VsockDevice;
  /** Runs a command, which must succeed and write no errors, and returns its output. */
  text(argv: readonly string[]): Promise<string>;
  /** Runs a `sh -e` script, which must succeed, and returns its output. */
  sh(script: string): Promise<string>;
  /** Waits for a server to listen on a TCP port. */
  listening(port: number): Promise<void>;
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
  { cpus = 1, devices = [] }: { cpus?: number; devices?: readonly Device[] } = {},
): Promise<System> {
  const disk = await (await build(root, options)).disk();
  const agent = guestAgent();
  const machine = await bootMachine({
    cpus,
    devices: [agent, entropyDevice(), blockDevice(disk), ...devices],
  });
  t.after(() => machine[Symbol.asyncDispose]());
  const guest = await agent.init(machine);
  await guest.fs.mkdir("/lower");
  await guest.mount("/dev/vda", "/lower", { type: "erofs", flags: MountFlags.RDONLY });
  await mount_overlay(guest, "/system", ["/lower"], "/rw");
  for (const path of ["/dev", "/proc", "/sys", "/run", "/tmp"])
    await guest.fs.mkdir(`/system${path}`, { recursive: true });
  await guest.mount("tmpfs", "/system/run", { type: "tmpfs", data: "mode=0755" });
  await guest.mount("tmpfs", "/system/tmp", { type: "tmpfs", data: "mode=1777" });
  await guest.enterRoot("/system");

  const decoder = new TextDecoder();
  const run = async (argv: readonly string[], name: string) => {
    const { status, stdout, stderr } = await guest.run(argv, { cwd: "/tmp" });
    const output = decoder.decode(stdout);
    const errors = decoder.decode(stderr);
    const how = status.signal === null ? `exited ${status.code}` : `died of ${status.signal}`;
    assert.ok(status.success, `${name} ${how}\n${output}${errors}`);
    return { output, errors };
  };
  return Object.assign(guest, {
    machine,
    vsock: agent.vsock,
    async text(argv: readonly string[]) {
      const { output, errors } = await run(argv, argv.join(" "));
      assert.equal(errors, "", argv.join(" "));
      return output;
    },
    async sh(script: string) {
      return (await run(["sh", "-ec", script], "script")).output;
    },
    async listening(port: number) {
      const address = `:${port.toString(16).toUpperCase().padStart(4, "0")}`;
      for (;;) {
        // A server on every address, IPv4 included, is only in the second file.
        const tables = ["/proc/net/tcp", "/proc/net/tcp6"];
        const sockets = await Promise.all(tables.map((path) => guest.fs.readTextFile(path)));
        // Each line has a number, the local and remote addresses, and the state.
        const fields = sockets
          .join("\n")
          .split("\n")
          .map((line) => line.trim().split(/\s+/));
        if (fields.some(([, local, , state]) => local?.endsWith(address) && state === "0A")) return;
        t.signal.throwIfAborted();
        await setTimeout(50);
      }
    },
  });
}
