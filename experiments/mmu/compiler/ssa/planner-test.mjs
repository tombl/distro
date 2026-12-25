import fs from 'node:fs';
import {makePlanner} from './planner.mjs';
import assert from 'node:assert/strict';
const [mode,name,reps]=process.argv.slice(2);
const src=fs.readFileSync('inputs/'+name+'.wasm');
assert(WebAssembly.validate(src));
const want=fs.readFileSync('out/'+name+'.'+mode+'.plan');
const p=makePlanner(mode),times=[];
for(let i=0;i<+reps;i++){
 const t=performance.now();
 const {sites,scratch}=p(src);
 const ms=performance.now()-t;
 const b=Buffer.from(sites.buffer,sites.byteOffset,sites.byteLength);
 assert(b.equals(want));
 console.log(JSON.stringify({mode,name,i,ms,scratch,plan:sites.byteLength,sites:sites.length}));
}
