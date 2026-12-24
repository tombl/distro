// Holds shared memories and an instance that imports each, then ends.
// (module (import "env" "memory" (memory 1 65536 shared)))
const bytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 2, 18, 1, 3, 101, 110, 118, 6, 109, 101, 109, 111, 114, 121, 2, 3, 1, 128, 128, 4]);
let memories, instances, delay;
onmessage = ({ data }) => {
  if (data !== "end") {
    ({ memories, delay } = data);
    const module = new WebAssembly.Module(bytes);
    instances = memories.map((memory) => new WebAssembly.Instance(module, { env: { memory } }));
    // The browser gives this lock back once it has stopped the worker.
    navigator.locks.request(data.name, () => { postMessage("ready"); return new Promise(() => {}); });
    return;
  }
  Atomics.add(new Int32Array(memories[0].buffer, 0, 1), 0, 1);
  postMessage("closed");
  for (const t = performance.now() + delay; performance.now() < t; );
  self.close();
};
