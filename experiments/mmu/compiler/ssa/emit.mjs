import fs from 'node:fs';
import {createHash} from 'node:crypto';
const [arm, name]=process.argv.slice(2);
const path=arm==='direct'?'../../models/rfields/dist/mmu.js':'./out/'+arm+'-host/dist/mmu.js';
const {transform_user_module}=await import(path);
const src=new Uint8Array(fs.readFileSync('inputs/'+name+'.wasm'));
const start=performance.now(), ret=transform_user_module(src,{inline:true,tlb:true}),ms=performance.now()-start;
const hash=createHash('sha256').update(ret).digest("hex");
console.log(JSON.stringify({arm,name,ms,hash,bytes:ret.length,ok:WebAssembly.validate(ret)}));
