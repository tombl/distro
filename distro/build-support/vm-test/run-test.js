#!/usr/bin/env node

import {
  closeSync,
  fstatSync,
  fsyncSync,
  openSync,
  readFileSync,
  readSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { EXIT_STATUS, LineDecoder, STATUS_PORT, decide, readStatus } from "./protocol.js";

// Anything that escapes is the harness's own failure, never the test's.
const harnessFailed = (error) => {
  console.error(`vm test harness error: ${error?.stack ?? error}`);
  process.exit(EXIT_STATUS.error);
};
process.on("uncaughtException", harnessFailed);
process.on("unhandledRejection", harnessFailed);

let cpus = 1;
let timeoutSeconds = 300;
const positional = [];
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index++) {
  if (args[index] === "--cpus") {
    cpus = Number(args[++index]);
  } else if (args[index] === "--timeout") {
    timeoutSeconds = Number(args[++index]);
  } else {
    positional.push(args[index]);
  }
}
const [lowlandPath, initramfsPath, ...diskPaths] = positional;
if (
  !lowlandPath ||
  !initramfsPath ||
  !Number.isSafeInteger(cpus) ||
  cpus < 1 ||
  !(timeoutSeconds > 0)
) {
  throw new Error(
    "usage: run-test.js [--cpus <count>] [--timeout <seconds>] <lowland> <initramfs> [disk ...]",
  );
}

// <lowland> is the package directory of the machine build under test.
const load = (layer) => import(pathToFileURL(join(lowlandPath, "dist", layer, "index.js")).href);
const { MachinePanicError, bootMachine } = await load("machine");
const { blockDevice, consoleDevice, entropyDevice, vsockDevice } = await load("devices");

// The outcome is settled once: by how the machine stopped (with the status
// test-init reported, if any), by the timeout, or early by a host-side check
// the test asked for, such as the kernel memory stages below.
let resolveResult;
const result = new Promise((resolve) => {
  resolveResult = resolve;
});
let settled = false;
let testStatus;
let machine;
let initialMemoryBytes;
let observingMemoryGrowth = false;
let memoryGrowthStage = 0;
let previousMemoryBytes;
let readyMemoryBytes;
let stepMemoryBytes;
let stepsWithGrowth = 0;

const KERNEL_MEMORY_MAXIMUM_BYTES = 0xffff * 0x10000;
const MAXIMUM_EXPECTED_INITIAL_MEMORY_BYTES = 16 * 0x100000;
// The guest writes 64 MiB in 1 MiB steps. Growing to exactly the pages in use
// grows in nearly every step; growing geometrically, in a few.
const MAXIMUM_STEPS_WITH_GROWTH = 8;

const VSOCK_ECHO_PORT = 7;
const VSOCK_CONNECT_MARKER = "::vsock::connect ";
const VSOCK_DIAL_TIMEOUT_MS = 30_000;
const VSOCK_DIAL_RETRY_MS = 10;

function finish(value) {
  if (settled) return;
  settled = true;
  resolveResult(value);
}

// A host-side assertion made on the test's behalf failed.
function fail(reason) {
  finish({ outcome: "fail", reason });
}

function harnessError(reason) {
  finish({ outcome: "error", reason });
}

function stopped(stop) {
  finish(decide(testStatus, stop));
}

function consumeLine(line) {
  if (line === "::kernel-memory::ready") {
    observingMemoryGrowth = true;
    console.log(`kernel memory after spawn: ${initialMemoryBytes} bytes`);
    if (initialMemoryBytes >= MAXIMUM_EXPECTED_INITIAL_MEMORY_BYTES) {
      fail(`kernel memory started at ${initialMemoryBytes} bytes instead of growing on demand`);
      return;
    }
    observeMemoryGrowth(0);
    return;
  }
  if (line === "::kernel-memory::step") {
    if (memoryGrowthStage !== 1) {
      fail("guest reported a step outside the sequential stage");
      return;
    }
    const current = machine.memory.buffer.byteLength;
    if (current > (stepMemoryBytes ?? previousMemoryBytes)) stepsWithGrowth++;
    stepMemoryBytes = current;
    void inputWriter.write(new Uint8Array([0x0a]));
    return;
  }
  if (line === "::kernel-memory::sequential") {
    console.log(`kernel memory grew in ${stepsWithGrowth} sequential steps`);
    if (stepsWithGrowth > MAXIMUM_STEPS_WITH_GROWTH) {
      fail(`kernel memory grew in ${stepsWithGrowth} of 64 steps instead of a few large ones`);
      return;
    }
    observeMemoryGrowth(1);
    return;
  }
  if (line.startsWith(VSOCK_CONNECT_MARKER)) {
    const port = Number(line.slice(VSOCK_CONNECT_MARKER.length));
    if (!Number.isSafeInteger(port) || port <= 0) {
      fail(`guest asked for a bad vsock port: ${line}`);
      return;
    }
    void serveGuestListener(port).catch((error) => {
      fail(`serving guest vsock port ${port} failed: ${error}`);
    });
    return;
  }
}

function observeMemoryGrowth(stage) {
  if (!machine) {
    fail("guest reported before machine initialization completed");
    return;
  }
  if (stage !== memoryGrowthStage) {
    fail(`unexpected kernel memory stage ${stage}`);
    return;
  }

  const current = machine.memory.buffer.byteLength;
  const names = ["ready", "sequential", "concurrent"];
  console.log(`kernel memory after ${names[stage]} stage: ${current} bytes`);
  // Growth is geometric, so the sequential write can fit in the headroom an
  // earlier doubling left; by the end of the concurrent stage, memory must
  // have grown past its size at the ready stage.
  if (stage === 1 && current < previousMemoryBytes) {
    fail(`kernel memory shrank: ${previousMemoryBytes} -> ${current} bytes`);
    return;
  }
  if (stage === 2 && current <= readyMemoryBytes) {
    fail(`kernel memory did not grow: ${readyMemoryBytes} -> ${current} bytes`);
    return;
  }
  if (current >= KERNEL_MEMORY_MAXIMUM_BYTES) {
    fail("kernel memory jumped to its maximum");
    return;
  }

  if (stage === 0) readyMemoryBytes = current;
  previousMemoryBytes = current;
  memoryGrowthStage++;
  if (stage < 2) void inputWriter.write(new Uint8Array([0x0a]));
}

function consoleOutput() {
  const decoder = new LineDecoder();
  // The guest's terminal ends lines with CRLF, and a Nix build log takes the
  // carriage return as a return to the start of the line, which blanks every
  // console line, failure reasons included. Echo LF line endings instead.
  let carriageReturn = false;
  return new WritableStream({
    write(chunk) {
      const echoed = [];
      for (const byte of chunk) {
        if (carriageReturn && byte !== 0x0a) echoed.push(0x0d);
        carriageReturn = byte === 0x0d;
        if (!carriageReturn) echoed.push(byte);
      }
      process.stdout.write(Uint8Array.from(echoed));
      for (const line of decoder.write(chunk)) consumeLine(line);
    },
    close() {
      if (carriageReturn) process.stdout.write("\r");
      for (const line of decoder.close()) consumeLine(line);
    },
    // The machine aborts its console streams when it stops. A device that
    // failed on its own ends machine.exited with a crash instead.
    abort() {},
  });
}

// An echo service guests can reach at (VMADDR_CID_HOST, port 7), covering
// guest-initiated vsock connections end to end. Reading zero bytes means the
// guest half-closed, so the echo is drained before the connection goes away.
async function echo(connection) {
  for (;;) {
    const chunk = await connection.read();
    if (chunk.byteLength === 0) return;
    await connection.write(chunk);
  }
}

const vsock = vsockDevice();
vsock.listen(VSOCK_ECHO_PORT, echo);

async function* chunks(connection) {
  for (;;) {
    const chunk = await connection.read();
    if (chunk.byteLength === 0) return;
    yield chunk;
  }
}

// test-init's report. Closing the connection is the acknowledgement it waits
// for before powering off, so finish any host-side checks of the running
// machine first.
vsock.listen(STATUS_PORT, async (connection) => {
  try {
    const status = await readStatus(chunks(connection));
    if (testStatus) {
      harnessError("test-init reported a status twice");
      return;
    }
    testStatus = status;
    console.log(`vm test status: ${JSON.stringify(status)}`);
    if (observingMemoryGrowth && status.exit === 0) observeMemoryGrowth(2);
  } catch (error) {
    harnessError(`reading the test status failed: ${error}`);
  } finally {
    connection.close();
  }
});

// The other direction: a guest that wants to be connected to prints
// "::vsock::connect <port>" and the runner dials that guest port and echoes
// there instead. AF_VSOCK has no /proc listing, so neither side can watch for
// the listener to appear; the guest is free to print the marker before it
// binds, and an unbound guest port resets rather than hangs, so this simply
// redials until the listener answers.
async function dialGuest(port) {
  const deadline = Date.now() + VSOCK_DIAL_TIMEOUT_MS;
  for (;;) {
    try {
      return await vsock.connect(port, { timeoutMs: VSOCK_DIAL_TIMEOUT_MS });
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, VSOCK_DIAL_RETRY_MS));
    }
  }
}

async function serveGuestListener(port) {
  const connection = await dialGuest(port);
  try {
    await echo(connection);
  } finally {
    connection.close();
  }
}

const input = new TransformStream();
const inputWriter = input.writable.getWriter();
const devices = [consoleDevice(input.readable, consoleOutput()), entropyDevice(), vsock];

const disks = [];
for (const diskPath of diskPaths) {
  const disk = openSync(diskPath, "r+");
  disks.push(disk);
  const { size } = fstatSync(disk);
  devices.push(
    blockDevice({
      capacity: size,
      read: async (offset, data) => {
        let read = 0;
        while (read < data.length) {
          const length = readSync(disk, data, read, data.length - read, offset + read);
          if (length === 0) break;
          read += length;
        }
        return read;
      },
      write: async (offset, data) => {
        let written = 0;
        while (written < data.length) {
          written += writeSync(disk, data, written, data.length - written, offset + written);
        }
        return written;
      },
      flush: async () => fsyncSync(disk),
    }),
  );
}

machine = await bootMachine({
  cpus,
  devices,
  bootConsole: consoleOutput(),
  initramfs: [readFileSync(initramfsPath)],
}).catch((error) => {
  harnessError(`machine failed to boot: ${error}`);
  return null;
});

if (machine) initialMemoryBytes = machine.memory.buffer.byteLength;

void machine?.exited.then((exit) => {
  if (exit.reason === "poweroff") stopped("poweroff");
  else if (exit.reason === "crash" && exit.error instanceof MachinePanicError) stopped("panic");
  else if (exit.reason === "crash") stopped({ error: `machine failed: ${exit.error}` });
  else stopped({ error: `machine ended (${exit.reason})` });
});
const timeout = setTimeout(() => stopped("timeout"), timeoutSeconds * 1000);

const outcome = await result;
clearTimeout(timeout);
// The test's result is in, so the machine has nothing left to flush.
await machine?.close();
for (const disk of disks) closeSync(disk);

if (outcome.outcome === "timeout") outcome.reason += ` (${timeoutSeconds} seconds)`;
if (outcome.outcome === "pass") console.log("vm test passed");
else console.error(`vm test ${outcome.outcome}: ${outcome.reason}`);
process.exitCode = EXIT_STATUS[outcome.outcome];
