// Benchmark adapter. The production version should operate per function.
// Its memory is scratch for the load-time tool, never guest memory.
import fs from 'node:fs';
export function makePlanner(name) {
 const code=fs.readFileSync(new URL('out/'+name+'.wasm',import.meta.url));
 const module=new WebAssembly.Module(code);
 return function analyze(input) {
   const {exports:e}=new WebAssembly.Instance(module);
   const ptr=e.input(input.length);
   new Uint8Array(e.memory.buffer,ptr,input.length).set(input);
   const n=e.scan();
   const sites=new Uint32Array(e.memory.buffer,e.pairs(),n).slice();
   return {sites, scratch:e.memory.buffer.byteLength};
 };
}
