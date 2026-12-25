import fs from 'node:fs';
for(const model of process.argv.slice(2)){
 const {transform_user_module:t}=await import('./'+model+'/dist/mmu.js');
 for(const f of ['busybox','rg','sqlite','clang']){
 const a=t(fs.readFileSync('../ssa/inputs/'+f+'.wasm'),{tlb:true,inline:true});
 if(!WebAssembly.validate(a))new WebAssembly.Module(a);
 console.log(model,f,a.length,'validated')
 }
}
