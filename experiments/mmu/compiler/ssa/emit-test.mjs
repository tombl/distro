import {execFileSync} from 'node:child_process';
import {strict as assert} from 'node:assert';
const P=65536, RW=0x5f, RO=0x4d;
const wasm=new Uint8Array(execFileSync('wasm-tools',['parse'],{input:`(module (import "env" "memory" (memory 8 8 shared))
(func (export "copy") (param i32 i32) (result i32)
 local.get 0 local.set 1
 local.get 0 i32.load local.get 1 i32.load offset=4 i32.add)
(func (export "join") (param i32 i32 i32) (result i32)
 local.get 0 local.set 1
 local.get 2 if nop else nop end
 local.get 0 i32.load local.get 1 i32.load offset=4 i32.add)
(func (export "diverge") (param i32 i32 i32) (result i32)
 local.get 2 if local.get 0 local.set 1 end
 local.get 0 i32.load local.get 1 i32.load i32.add)
(func (export "fields") (param i32) (result i32)
 local.get 0 i32.load local.get 0 i32.load offset=4 i32.add)
(func (export "mixed") (param i32 i32) (result i32)
 local.get 0 i32.const 1234 i32.store
 local.get 1 i32.load
 local.get 0 i32.load i32.add)
(func (export "conditional") (param i32 i32)
 block
   local.get 0 i32.load br_if 0
   local.get 0 i32.const 1 i32.store
   local.get 1 i32.const 333 i32.store
 end)
(func (export "skip") (param i32 i32)
 block
   local.get 0 i32.load br_if 0
   local.get 0 i32.const 1 i32.store
   local.get 1 i32.const 333 i32.store
 end)
(func (export "assign") (param i32 i32) (result i32)
 local.get 0 i32.load local.get 1 local.set 0 local.get 0 i32.load i32.add)
(func (export "teed") (param i32 i32) (result i32)
 local.get 0 local.tee 1 i32.load local.get 1 i32.load offset=4 i32.add)
(func (export "prefix") (param i32 i32) (result i32)
 local.get 1 local.get 0 i32.load local.get 0 i32.load offset=4 i32.add i32.add)
(func (export "modify") (param i32 i32) (result i32)
 local.get 0 i32.load local.get 0 local.get 1 i32.store i32.const 1 i32.add)
(func (export "boundary") (param i32) (result i32)
 local.get 0 i32.load local.get 0 i32.load offset=4 i32.add)
(func (export "call") (param i32 i32) (result i32)
 local.get 0 i32.load local.get 1 i32.load drop local.get 0 i32.load i32.add)
)`}));
for(const model of ['linear-host','ssa-host']){
 const {transform_user_module}=await import('./out/'+model+'/dist/mmu.js');
 const b=transform_user_module(wasm,{tlb:true,inline:true});
 const compiled=new WebAssembly.Module(b);
 for(const hot of [true,false]){
  const memory=new WebAssembly.Memory({initial:32,maximum:65535,shared:true});
  const words=new Uint32Array(memory.buffer),pgd=P,tlb=6*P;
  words[pgd/4]=2*P;
  function flush(){words.fill(0,tlb/4,tlb/4+2048);words[tlb/4]=words[tlb/4+2]=P;}
  function map(v,p,flags=RW){
    words[P/2+v]=p*P+flags;
    if(!hot || !flags)return;
    const off=tlb/4+(v&511)*4;
    words[off]=v*P;words[off+1]=(p-v)*P;
    if(flags===RW){words[off+2]=v*P;words[off+3]=(p-v)*P;}
  }
  const faults=[];
  let mode;
  const f=new WebAssembly.Instance(compiled,{env:{memory},linux:{pgd,tlb,poll(){},fault(a,write){
    faults.push([a,write]);flush();
    if(mode==='remap' && a===3*P && !write){
      map(1,14);map(3,15);return 15*P;
    }
    if(mode==='cow'&&a===P&&write){
      words[14*P/4]=words[10*P/4];map(1,14);return 14*P;
    }
    throw new Error('unexpected fault '+a+' '+write);
  }}}).exports;
  flush();map(1,10);map(2,13);
  words[10*P/4]=5;words[10*P/4+1]=7;words[13*P/4]=13;words[11*P/4-1]=11;
  assert.equal(f.copy(P,2*P),12);
  assert.equal(f.join(P,2*P,0),12);assert.equal(f.join(P,2*P,1),12);
  assert.equal(f.diverge(P,2*P,0),18);assert.equal(f.diverge(P,2*P,1),10);
  assert.equal(f.copy(2*P-4,P),24);
  assert.equal(f.fields(P),12);assert.equal(f.teed(P,0),12);assert.equal(f.prefix(P,25),37);
  assert.equal(f.boundary(2*P-4),24);assert.equal(f.assign(P,2*P),18);
  assert.equal(f.mixed(P,2*P),1247);assert.equal(words[10*P/4],1234);
  f.conditional(P,2*P);assert.equal(words[13*P/4],13);
  words[10*P/4]=0; f.conditional(P,2*P);assert.equal(words[13*P/4],333);
  flush();map(1,10,RO);f.skip(P,3*P);assert.deepEqual(faults,[]);
  mode='cow';assert.equal(f.modify(P,77),2);assert.equal(words[10*P/4],1);assert.equal(words[14*P/4],77);
  assert.deepEqual(faults,[[P,1]]);
  mode='remap';flush();map(1,10);assert.equal(f.call(P,3*P),78);
  assert.deepEqual(faults,[[P,1],[3*P,0]]);
  assert.throws(()=>f.fields(-4),/unexpected fault -4 0/);
  console.log(model,hot?'hot':'cold','PASS',b.length);
 }
}
