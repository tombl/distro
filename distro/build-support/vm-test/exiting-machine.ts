import { registerHooks } from "node:module";

// Stands in for the lowland package, when preloaded into run-test.ts.
registerHooks({
  resolve: (specifier, context, next) =>
    specifier.startsWith("lowland/")
      ? { url: import.meta.url, shortCircuit: true }
      : next(specifier, context),
});

// The console ends during teardown, before the machine can report its exit.
let output: WritableStream<Uint8Array>;

export function blockDevice() {}
export function entropyDevice() {}
export class MachinePanicError extends Error {}
export function vsockDevice() {
  return { listen() {} };
}
export function consoleDevice(_input: ReadableStream, stream: WritableStream<Uint8Array>) {
  output = stream;
}

async function exit() {
  if (process.env.GUEST_CRASH) {
    await output.abort();
    return { reason: "crash", error: new Error("device teardown failed") };
  }
  await output.close();
  return { reason: "poweroff" };
}

export async function bootMachine() {
  return {
    memory: new WebAssembly.Memory({ initial: 1 }),
    exited: exit(),
    async close() {},
    async [Symbol.asyncDispose]() {},
  };
}
