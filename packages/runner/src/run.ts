#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// This package. CUTOVER: goes when `lowland run` lands.

import {
  bootConsole,
  bootMachine,
  consoleDevice,
  entropyDevice,
  workerDevice,
} from "lowland/machine";
import { availableParallelism } from "node:os";
import { Readable, Writable } from "node:stream";
import { parseArgs } from "node:util";
import { Worker } from "node:worker_threads";
import { configureShares, type ShareArgument } from "./shares.ts";

function assert(cond: unknown, message = "Assertion failed"): asserts cond {
  if (!cond) throw new Error(message);
}

const cpus = availableParallelism();

const parsed = parseArgs({
  args: process.argv.slice(2),
  allowNegative: true,
  tokens: true,
  options: {
    cmdline: {
      short: "c",
      type: "string",
      default: "",
    },
    cpus: {
      short: "j",
      type: "string",
      default: cpus.toString(),
    },
    help: {
      short: "h",
      type: "boolean",
      default: false,
    },
    console: {
      type: "boolean",
      default: true,
    },
    entropy: {
      type: "boolean",
      default: true,
    },
    disk: {
      type: "string",
      default: [],
      multiple: true,
    },
    share: {
      type: "string",
      multiple: true,
    },
    "share-ro": {
      type: "string",
      multiple: true,
    },
  },
});
const args = parsed.values;

if (args.help) {
  console.log(`usage: run.ts [options]

options:
  -c, --cmdline <string>  Command line arguments to pass to the kernel
  -j, --cpus <number>     Number of CPUs to use (default: number of CPUs on the machine)
      --no-console        Don't attach a console device
      --no-entropy        Don't attach an entropy device
      --disk <string>     Path to a disk image to use (can be specified multiple times)
      --share HOST:GUEST  Mount a host directory read-write (can be specified multiple times)
      --share-ro HOST:GUEST
                          Mount a host directory read-only (can be specified multiple times)
  -h, --help              Show this help message
`);
  process.exit(0);
}

assert(!Number.isNaN(parseInt(args.cpus, 10)), "cpus must be a number");

const devices = [];
let restoreTerminal = () => {};

const shareArguments: ShareArgument[] = [];
for (const token of parsed.tokens) {
  if (token.kind !== "option" || (token.name !== "share" && token.name !== "share-ro")) continue;
  assert(token.value !== undefined, `--${token.name} requires HOST:GUEST`);
  shareArguments.push({ value: token.value, readOnly: token.name === "share-ro" });
}
const shares = configureShares(shareArguments);
devices.push(...shares.devices);

if (args.console) {
  if (process.stdin.isTTY) {
    let raw = false;

    restoreTerminal = () => {
      if (!raw) return;
      raw = false;
      process.stdin.setRawMode(false);
    };

    const exitFromSignal = (signal: NodeJS.Signals, code: number) => {
      process.on(signal, () => {
        restoreTerminal();
        process.exit(code);
      });
    };

    process.stdin.setRawMode(true);
    raw = true;

    process.on("exit", restoreTerminal);
    exitFromSignal("SIGHUP", 129);
    exitFromSignal("SIGINT", 130);
    exitFromSignal("SIGQUIT", 131);
    exitFromSignal("SIGTERM", 143);
  }

  const device = consoleDevice(
    Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
    Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
  );
  devices.push(device);

  if (process.stdout.isTTY) {
    const resize = () => {
      const { columns, rows } = process.stdout;
      if (columns > 0 && rows > 0) device.resize(columns, rows);
    };
    resize();
    process.stdout.on("resize", resize);
  }
}

if (args.entropy) {
  devices.push(entropyDevice());
}

for (const disk of args.disk) {
  const worker = new Worker(new URL("./disk-worker.ts", import.meta.url), {
    workerData: { path: disk },
  });
  try {
    const device = await workerDevice(worker);
    void device.virtio.closed.finally(() => worker.terminate()).catch(() => {});
    devices.push(device);
  } catch (error) {
    await worker.terminate();
    throw error;
  }
}

const machine = await bootMachine({
  args: ["root=/dev/vda", "rootwait", "init=/init", args.cmdline, shares.cmdline].filter(Boolean),
  cpus: parseInt(args.cpus, 10),
  plugins: [bootConsole(Writable.toWeb(process.stderr) as WritableStream<Uint8Array>), ...devices],
});

const exit = await machine.exited;
if (exit.reason === "crash") {
  console.error(exit.error);
  process.exitCode = 1;
}
restoreTerminal();
if (args.console) process.stdin.pause();
