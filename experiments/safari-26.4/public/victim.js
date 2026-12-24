// Holds shared memories and an instance that imports each, then ends.
// (module (import "env" "memory" (memory 1 65536 shared)) (func) ... (func)), with `count` functions
const program = (count) => {
  const number = (n) => (n < 128 ? [n] : [(n & 127) | 128, n >> 7]);
  const section = (id, body) => [id, ...number(body.length), ...body];
  return new Uint8Array([
    0, 97, 115, 109, 1, 0, 0, 0,
    ...section(1, [1, 96, 0, 0]),
    ...section(2, [1, 3, 101, 110, 118, 6, 109, 101, 109, 111, 114, 121, 2, 3, 1, 128, 128, 4]),
    ...section(3, [...number(count), ...Array(count).fill(0)]),
    ...section(10, [...number(count), ...Array(count).fill([2, 0, 11]).flat()]),
  ]);
};
let memories, instances, delay;
onmessage = ({ data }) => {
  if (data !== "end") {
    ({ memories, delay } = data);
    const module = new WebAssembly.Module(program(data.functions));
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
