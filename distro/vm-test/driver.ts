// Shared pieces of the node:test VM suites (scripts/test-suites.json). Suites
// boot prebuilt images with the public lowland API and own their assertions;
// the images only install what the tests run.
//
// Suites import lowland through this module, because only this package
// depends on it.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bootLinux, type Linux } from "lowland";
import type { RunOptions } from "lowland/guest";
import {
  blockDevice,
  bootConsole,
  bootMachine,
  consoleDevice,
  diskStorage,
  entropyDevice,
  type Machine,
} from "lowland/machine";
import { LineDecoder } from "./protocol.ts";

export { suiteAsset } from "../../scripts/test-assets.ts";
export { bootLinux, type Linux };

/** A finished command, with its output as text. */
export interface Output {
  code: number | null;
  signal: string | number | null;
  stdout: string;
  stderr: string;
}

const decoder = new TextDecoder();

/** Runs a command in the guest and collects it, whatever its status. */
export async function run(
  linux: Linux,
  argv: readonly string[],
  options?: RunOptions,
): Promise<Output> {
  const { status, stdout, stderr } = await linux.run(argv, options);
  return {
    code: status.code,
    signal: status.signal,
    stdout: decoder.decode(stdout),
    stderr: decoder.decode(stderr),
  };
}

function describe(argv: readonly string[], output: Output) {
  const status = output.signal === null ? `exit ${output.code}` : `signal ${output.signal}`;
  return `${argv.join(" ")}: ${status}\n--- stdout\n${output.stdout}--- stderr\n${output.stderr}`;
}

/** Runs a command that must succeed, and returns its standard output. */
export async function check(
  linux: Linux,
  argv: readonly string[],
  options?: RunOptions,
): Promise<string> {
  const output = await run(linux, argv, options);
  assert.equal(output.code, 0, describe(argv, output));
  return output.stdout;
}

/**
 * The versions in the image's APK database by package name, without the
 * release suffix. Tests compare what a program reports with what was built.
 */
export async function installedVersions(linux: Linux): Promise<Map<string, string>> {
  const database = await linux.fs.readTextFile("/lib/apk/db/installed");
  const versions = new Map<string, string>();
  for (const record of database.split("\n\n")) {
    const name = /^P:(.*)$/m.exec(record)?.[1];
    const version = /^V:(.*)$/m.exec(record)?.[1];
    if (name && version) versions.set(name, version.replace(/-r\d+$/, ""));
  }
  return versions;
}

/** A machine booted without the guest agent, observed through its console. */
export interface RawMachine extends AsyncDisposable {
  readonly machine: Machine;
  /** Every console line so far. */
  readonly lines: readonly string[];
  /**
   * Resolves with the console lines up to and including the first that
   * matches. Rejects if the machine ends first or the kernel panics.
   */
  until(match: (line: string) => boolean): Promise<string[]>;
}

export interface RawBootOptions {
  /** The initramfs to boot, as a file. */
  initramfs: string;
  /** Read-only disks, in order: the first is /dev/vda. */
  disks?: readonly string[];
  cpus?: number;
  signal?: AbortSignal;
}

/**
 * Boots an initramfs and disks with `bootMachine()` alone, for tests that
 * must not depend on the guest agent: the early boot oracle below it.
 */
export async function bootRaw(options: RawBootOptions): Promise<RawMachine> {
  const lines: string[] = [];
  let failure: Error | undefined;
  const waiters = new Set<() => void>();
  const wake = () => {
    for (const waiter of waiters) waiter();
  };
  const consume = (line: string) => {
    lines.push(line);
    if (line.includes("Kernel panic - not syncing")) failure ??= new Error(line);
    wake();
  };
  // The boot console and the console device each get their own decoder, so
  // a line split between them is never joined.
  const output = () => {
    const lineDecoder = new LineDecoder();
    return new WritableStream<Uint8Array>({
      write: (chunk) => lineDecoder.write(chunk).forEach(consume),
      close: () => lineDecoder.close().forEach(consume),
    });
  };

  const disks = await Promise.all(
    (options.disks ?? []).map(async (path) =>
      blockDevice(await diskStorage(readFileSync(path), { writable: false })),
    ),
  );
  const initramfs = readFileSync(options.initramfs);
  const machine = await bootMachine({
    cpus: options.cpus ?? 1,
    plugins: [
      { configure: (setup) => setup.initramfs.add(initramfs) },
      bootConsole(output()),
      consoleDevice(null, output()),
      entropyDevice(),
      ...disks,
    ],
  });
  if (options.signal?.aborted) machine.kill();
  else options.signal?.addEventListener("abort", machine.kill, { once: true });
  void machine.exited.then((exit) => {
    failure ??= new Error(
      exit.reason === "crash"
        ? `machine failed: ${exit.error}`
        : `machine ended (${exit.reason}) before the test finished`,
    );
    wake();
  });

  return {
    machine,
    lines,
    until(match) {
      return new Promise((resolve, reject) => {
        const poll = () => {
          const index = lines.findIndex(match);
          if (index >= 0) resolve(lines.slice(0, index + 1));
          else if (failure) reject(new Error(`${failure.message}\n${lines.join("\n")}`));
          else return;
          waiters.delete(poll);
        };
        waiters.add(poll);
        poll();
      });
    },
    async [Symbol.asyncDispose]() {
      machine.kill();
      await machine.exited;
    },
  };
}
