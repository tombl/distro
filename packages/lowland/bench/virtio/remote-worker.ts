// The worker side of core.ts: devices behind serveDevice, and the bare
// message round trip that bounds them.
import { parentPort, workerData } from "node:worker_threads";
import { serveDevice } from "../../src/machine/virtio/remote.ts";
import { device, type DeviceName } from "./devices.ts";

const { mode, name } = workerData as { mode: "echo" | "serve" | "park"; name?: DeviceName };
const port = parentPort!;

if (mode === "serve") {
  serveDevice(port, device(name!));
} else if (mode === "echo") {
  port.on("message", (value) => port.postMessage(value));
} else {
  // A vCPU's round trip: post a message to the main thread, then park on
  // shared memory until it answers.
  port.once("message", ({ words, rounds }: { words: Int32Array; rounds: number }) => {
    const samples = new Float64Array(rounds);
    for (let i = 0; i < rounds; i++) {
      const start = performance.now();
      port.postMessage(0);
      Atomics.wait(words, 0, i);
      samples[i] = performance.now() - start;
    }
    port.postMessage(samples);
  });
}
