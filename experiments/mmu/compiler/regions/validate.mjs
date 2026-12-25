import {readFileSync} from 'node:fs'
for(const m of ['rfields','rpair']) {
 const {transform_user_module}=await import('../../models/'+m+'/dist/mmu.js');
 for(const f of ['mmu-busybox/bin/busybox','compiler/plan/probe/bin/llvm-ar','compiler/make/make.wasm','compiler/plan/probe/bin/lld','compiler/plan/probe/bin/clang-22']){
  const input=new Uint8Array(readFileSync(f));
  const b=transform_user_module(input,{inline:true,tlb:true});
  if(!WebAssembly.validate(b))new WebAssembly.Module(b);
  console.log(m,f,b.length,'PASS');
 }
}
