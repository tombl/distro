// Fills the end of a memory that another worker has just grown.
// (module (import "e" "m" (memory 1 1024 shared)) (func (export "fill") (param i32 i32) (memory.fill (local.get 0) (i32.const 7) (local.get 1))))
const bytes = Uint8Array.from("0061736d0100000001060160027f7f00020a010165016d0203018008030201000708010466696c6c00000a0d010b00200041072001fc0b000b".match(/../g), (h) => parseInt(h, 16));
let fill;
onmessage = ({ data }) => {
  if (data.memory) { fill = new WebAssembly.Instance(new WebAssembly.Module(bytes), { e: { m: data.memory } }).exports.fill; fill(0, 16); return postMessage("ready"); }
  try { fill(data.at, 65536); postMessage("ok"); } catch (error) { postMessage(String(error)); }
};
