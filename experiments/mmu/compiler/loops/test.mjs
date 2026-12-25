import {execFileSync} from 'node:child_process';
import {strict as assert} from 'node:assert';
import {readFileSync,writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const P=65536;
const input=new Uint8Array(execFileSync('wasm-tools',['parse'],{input:`(module
(import "env" "memory" (memory 8 8 shared))
(func (export "sum") (param $p i32)(param $n i32)(result i32)(local $sum i32)
 block
   local.get $n i32.eqz br_if 0
   loop
     local.get $sum local.get $p i32.load8_u i32.add local.set $sum
     local.get $p i32.const 1 i32.add local.set $p
     local.get $n i32.const 1 i32.sub local.tee $n br_if 0
   end
 end local.get $sum)
(func (export "search") (param $p i32)(param $n i32)(result i32)
 block
  loop
   local.get $p i32.load i32.eqz br_if 1
   local.get $p i32.const 4 i32.add i32.load i32.eqz br_if 1
   local.get $p i32.const 8 i32.add local.set $p
   local.get $n i32.const 1 i32.sub local.tee $n br_if 0
  end
 end local.get $p)
(func (export "pair") (param $a i32)(param $b i32)(param $n i32)(result i32)
 block
  loop
   local.get $a i32.load8_u local.get $b i32.load8_u i32.eq
   if
     local.get $a i32.const 1 i32.add local.set $a
     local.get $b i32.const 1 i32.add local.set $b
     local.get $n i32.const 1 i32.sub local.tee $n br_if 1
     br 2
   end
  end
 end local.get $n)
(func (export "branch") (param $p i32)(param $v i32)
 local.get $p i32.load8_u
 if
   local.get $p local.get $v i32.store8 offset=1
 else
   local.get $p i32.load offset=4 drop
 end)
(func (export "skip") (param $p i32)
 block
  local.get $p i32.load8_u br_if 0
  local.get $p i32.load offset=8 drop
 end)
(func (export "alias") (param $p i32)(param $q i32)
 local.get $p local.set $q
 local.get $p i32.load8_u
 if local.get $q i32.const 47 i32.store8 offset=12 end)
(func (export "retarget") (param $p i32)(param $v i32)
  local.get $p i32.load8_u
  if local.get $v local.set $p end
  local.get $p i32.const 81 i32.store8)
(func (export "skip_update") (param $p i32)(param $n i32)(param $do i32)(result i32)(local $sum i32)
  loop
   local.get $sum local.get $p i32.load8_u i32.add local.set $sum
   local.get $do if local.get $p i32.const 1 i32.add local.set $p end
   local.get $n i32.const 1 i32.sub local.tee $n br_if 0
  end local.get $sum)
)`}));
writeFileSync('out/cases.wasm',input);
execFileSync('stat/target/release/guard-study',['out/cases.wasm','/dev/null','out/cases.same']);
globalThis.testsame=readFileSync('out/cases.same');
for (const model of ['../../models/rfields','chunk','cross','ssa']) {
 const file=model+'/dist/mmu.js';
 const src=readFileSync(file,'utf8').replace('this.same=plan(bytes);','this.same=globalThis.testsame;').replace('"./wasm_binary.js"',JSON.stringify(pathToFileURL(file.replace('mmu.js','wasm_binary.js')).href))
   .replace('if(this.bytes.length>1000000)console.error("REGION",this.bytes.length,module.length,JSON.stringify(this.totals));','globalThis.transformed=this.totals;');
 const {transform_user_module}=await import('data:text/javascript;base64,'+Buffer.from(src).toString('base64'));
 for(const cold of [true,false]){
  const code=transform_user_module(input,{inline:true,tlb:true,poll_interval:7});
  if(model==='chunk')assert.equal(globalThis.transformed.strips,3);
  if(model==='ssa')assert(globalThis.transformed.aliases>0);
  if(model==='cross')assert(globalThis.transformed.control>=2);
  const memory=new WebAssembly.Memory({initial:24,maximum:65535,shared:true});
  const mem=new Uint8Array(memory.buffer),words=new Uint32Array(memory.buffer);
  const pgd=P,tlb=6*P;
  words[pgd/4]=2*P;
  function flush(){words.fill(0,tlb/4,tlb/4+2048); words[tlb/4]=words[tlb/4+2]=P;}
  function map(v,f,writable=true){
   words[P/2+v]=f*P+(writable?0x5f:0x4d);
   let at=tlb/4+(v&511)*4;
   if(!cold){
    words[at]=v*P;words[at+1]=(f-v)*P;
    if(writable){words[at+2]=v*P;words[at+3]=(f-v)*P;}
   }
  }
  let cow=0, polls=0,remap=false,current=0; const marks=[];
  const compiled=new WebAssembly.Module(code);
  const fresh=()=>new WebAssembly.Instance(compiled,{env:{memory},linux:{pgd,tlb,
   poll(){
    polls++;
    if(remap){flush();current^=1;map(1,current?14:10);}
   },
   fault(a,w){
    if(w && a===P+1){cow++;mem.copyWithin(16*P,10*P,11*P);flush();map(1,16);return 16*P+1;}
    throw Error('Unexpected fault '+(a>>>0)+' write='+w);
   }
  }}).exports;
  const f=fresh();
  flush();map(1,10);map(2,13);map(3,18);
  mem.fill(3,10*P,11*P);mem.fill(7,13*P,14*P);mem.fill(3,18*P,19*P);
  assert.equal(f.sum(0xffffffff,0),0);
  for(const n of [1,2,7,31,32,33,63,64,65,512]){
   assert.equal(f.sum(P,n),3*n);
   const k=Math.min(n,17);
   assert.equal(f.sum(2*P-k,n),k*3+(n-k)*7);
   assert.equal(f.search(P,n),P+n*8);
   assert.equal(f.pair(P,3*P,n),0);
  }
  assert.equal(f.pair(2*P-29,3*P,55),26);
  assert.equal(f.search(2*P-3,3),2*P+21);
  f.skip(4*P-1);
  f.alias(P,2*P);
  assert.equal(mem[10*P+12],47);
  assert.equal(mem[13*P+12],7);
  mem[10*P+12]=3;
  f.retarget(P,2*P);
  assert.equal(mem[13*P],81);
  assert.equal(mem[10*P],3);
  mem[10*P+1]=19;
  assert.equal(f.skip_update(P,5,0),15);
  assert.equal(f.skip_update(P,5,1),31);
  mem[10*P+1]=3;
  flush();map(1,10,false);mem[10*P]=0;f.branch(P,9);assert.equal(cow,0);
  mem[10*P]=1;f.branch(P,9);assert.equal(cow,1);assert.equal(mem[10*P+1],3);assert.equal(mem[16*P+1],9);
  // Fresh instance, every seventh tick changes the frame. Compare to scalar
  // accounting without assuming which iteration the function entry charged.
  mem.fill(3,10*P,11*P);mem.fill(11,14*P,15*P);remap=true;
  for(const n of [1,2,6,7,8,31,32,33,75,511]){
   flush();map(1,10);current=0;polls=0;
   marks.push([n,fresh().sum(P,n),polls]);
  }
  const key='master'+cold;
  if(model.startsWith('..'))globalThis[key]=marks;
  else assert.deepEqual(marks,globalThis[key]);
  console.log(model,cold?'cold':'hot','PASS',JSON.stringify(globalThis.transformed),marks.at(-1));
 }
}
