// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot, type System } from "../../../../test/pkgs/guest.ts";
import { merge } from "../../../build/index.ts";
import { utilLinux } from "../../index.ts";

/** Where upstream's test programs are. */
export const TESTS = "/usr/libexec/util-linux-tests";

export async function start(t: TestContext) {
  const { options } = await fixture(t);
  return boot(t, merge(utilLinux(), utilLinux().tests), options);
}

/** Runs a command, which may fail. `status` is its exit code, or the signal it died of. */
export async function run(
  guest: System,
  argv: readonly string[],
  {
    input = "",
    env,
  }: { input?: string | Uint8Array<ArrayBuffer>; env?: Record<string, string> } = {},
) {
  const child = await guest.spawn(argv, { cwd: "/tmp", env });
  const [out, err, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.status,
    new Blob([input]).stream().pipeTo(child.stdin),
  ]);
  return { out, err, status: status.signal ?? status.code };
}

/** Waits for a check to return something truthy, and returns that. */
export async function until<T>(what: string, check: () => Promise<T>) {
  const deadline = performance.now() + 10_000;
  for (;;) {
    const result = await check();
    if (result) return result;
    assert.ok(performance.now() < deadline, `waited too long for ${what}`);
    await setTimeout(20);
  }
}

/** What a file contains, or nothing if there is none. */
export const read = (guest: System, path: string) =>
  guest.fs.readTextFile(path).catch((error) => {
    if (error.code === "ENOENT" || error.code === "ESRCH") return "";
    throw error;
  });

export async function exists(guest: System, path: string) {
  return (await guest.run(["test", "-e", path])).status.success;
}

/** Sends a signal, which can be one that `Child.kill` has no name for. */
export const kill = (guest: System, signal: string, pid: number) =>
  guest.text(["kill", `-${signal}`, String(pid)]);

const SIGNALS = {
  HUP: 1,
  INT: 2,
  QUIT: 3,
  USR2: 12,
  PIPE: 13,
  ALRM: 14,
  TERM: 15,
  CONT: 18,
  TSTP: 20,
  WINCH: 28,
};

/** Whether a set of signals, as /proc shows it, has all of these. */
export function has_signals(set: string, ...names: (keyof typeof SIGNALS)[]) {
  const bits = BigInt(`0x${set}`);
  return names.every((name) => (bits >> BigInt(SIGNALS[name] - 1)) & 1n);
}

/** A process's state and signals, or nothing if it is gone. */
export async function process_status(guest: System, pid: number) {
  const status = await read(guest, `/proc/${pid}/status`);
  if (!status) return undefined;
  const field = (name: string) => {
    const [, value] = new RegExp(`^${name}:\\t(\\w+)`, "m").exec(status) ?? [];
    assert.ok(value, `${name} in ${status}`);
    return value;
  };
  return {
    /** Such as S for a process that sleeps, T for a stopped one or Z for a zombie. */
    state: field("State"),
    parent: Number(field("PPid")),
    blocked: field("SigBlk"),
    pending: BigInt(`0x${field("ShdPnd")}`) !== 0n,
  };
}

/** Waits until a process sleeps and has seen every signal sent to it. */
export const settled = (guest: System, pid: number) =>
  until(`process ${pid} to settle`, async () => {
    const status = await process_status(guest, pid);
    return status?.state === "S" && !status.pending;
  });

/** Waits until a process has a descriptor that /proc describes this way. */
export const has_descriptor = (guest: System, pid: number, info: RegExp) =>
  until(`process ${pid} to have ${info}`, async () =>
    info.test(await guest.sh(`cat /proc/${pid}/fdinfo/* 2>/dev/null || true`)),
  );
