// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import {
  type Artifact,
  type BuildResult,
  build as build_artifact,
  exec,
  host,
  select,
  tree,
} from "../../src/build/index.ts";
import { type ConsoleDevice, consoleDevice } from "../../src/devices/index.ts";
import { type Machine, MachinePanicError } from "../../src/machine/index.ts";
import { diskStore } from "../../src/node/index.ts";
import { lib } from "../../src/pkgs/index.ts";

/** Builds through the default store, so that only changed sources compile again. */
export function build(artifact: Artifact): Promise<BuildResult> {
  return build_artifact(artifact, { store: diskStore() });
}

/**
 * Every program in probes/. They compile in one step because a machine takes
 * far longer to load the compiler than to compile one of them.
 */
export const programs = exec({
  label: "kernel probes",
  root: tree({ "/": lib.seed, "/src": host(new URL("probes", import.meta.url)) }),
  env: lib.BUILD_ENV,
  cwd: "/src",
  argv: ["sh", "-ec", `mkdir /out; ls | grep '\\.c' | xargs -P "$CORES" -n 1 sh ./compile.sh`],
});

/** Packs an initramfs for `bootMachine`. */
export async function pack(contents: Artifact): Promise<Uint8Array> {
  const archive = await build(lib.cpio(contents));
  return new Uint8Array(await (await archive.read()).arrayBuffer());
}

let packed: Promise<Uint8Array> | undefined;

/** The initramfs every probe boots from: init.c and all the probes. */
export function probes(): Promise<Uint8Array> {
  const directory = tree({});
  return (packed ??= pack(
    tree({
      "/dev": directory,
      "/proc": directory,
      "/tmp": directory,
      "/init": select(programs, "/init"),
      "/probes": programs,
    }),
  ));
}

/** The guest's console, which keeps everything printed. */
export class Console {
  readonly device: ConsoleDevice;
  /** What the guest printed so far, with LF line endings. */
  text = "";
  #input: ReadableStreamDefaultController<Uint8Array> | undefined;
  #stopped = false;
  #position = 0;
  #changed = Promise.withResolvers<void>();

  constructor() {
    const decoder = new TextDecoder();
    const stop = () => {
      this.#stopped = true;
      this.#changed.resolve();
    };
    this.device = consoleDevice(
      new ReadableStream({ start: (controller) => void (this.#input = controller) }),
      new WritableStream({
        write: (chunk) => {
          this.text += decoder.decode(chunk, { stream: true }).replaceAll("\r", "");
          this.#changed.resolve();
          this.#changed = Promise.withResolvers();
        },
        close: stop,
        abort: stop,
      }),
    );
  }

  type(text: string) {
    this.#input!.enqueue(new TextEncoder().encode(text));
  }

  /** Waits for the next line equal to `line`, after the last one waited for. */
  async line(line: string) {
    for (;;) {
      const at = `\n${this.text}`.indexOf(`\n${line}\n`, this.#position);
      if (at !== -1) {
        this.#position = at + line.length + 1;
        return;
      }
      if (this.#stopped) assert.fail(`the machine stopped before printing ${line}\n${this.text}`);
      await this.#changed.promise;
    }
  }
}

/** Options for `bootMachine`, and the console to read the result from. */
export interface Probe {
  readonly args: readonly string[];
  readonly initramfs: readonly Uint8Array[];
  readonly devices: readonly [ConsoleDevice];
  readonly signal: AbortSignal;
  readonly console: Console;
}

/**
 * Prepares to boot a program from probes/, which init.c runs as /test and
 * which passes by exiting with status 0. The machine is killed two minutes
 * from when this resolves.
 */
export async function probe(
  t: TestContext,
  name: string,
  options: {
    /** More of the initramfs, by absolute path. */
    readonly files?: Readonly<Record<string, Artifact>>;
  } = {},
): Promise<Probe> {
  const initramfs = [await probes()];
  if (options.files) initramfs.push(await pack(tree(options.files)));
  const console = new Console();
  return {
    args: [`PROBE=${name}`],
    initramfs,
    devices: [console.device],
    signal: AbortSignal.any([t.signal, AbortSignal.timeout(120_000)]),
    console,
  };
}

/** Waits for the machine to power off, and fails unless the probe exited with status 0. */
export async function assertPassed(machine: Machine, { console }: Probe) {
  const exit = await machine.exited;
  const [, how, code] = /\n::test (\w+) (\d+)\n/.exec(console.text) ?? [];
  let failure: string | undefined;
  if (exit.reason === "kill") failure = "the machine was stopped before the probe finished";
  else if (exit.reason === "crash")
    failure =
      exit.error instanceof MachinePanicError
        ? "the kernel panicked"
        : `the machine crashed: ${exit.error}`;
  else if (how === undefined) failure = `the machine ended (${exit.reason}) without a result`;
  else if (how === "error") failure = `init could not run the probe: errno ${code}`;
  else if (how === "signal") failure = `the probe was killed by signal ${code}`;
  else if (code !== "0") failure = `the probe exited with status ${code}`;
  if (failure) assert.fail(`${failure}\n${console.text}`);
}
