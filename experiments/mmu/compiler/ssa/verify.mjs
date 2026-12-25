// Fast checks on artifacts. Timing and guest-boot replay have separate drivers.
import {readFileSync} from 'node:fs'
import {strict as assert} from 'node:assert'
import {transform_user_module} from '../../models/v7/dist/mmu.js'
const bytes = name => readFileSync('out/'+name)
for (const name of ['timer','busybox']) {
  assert.throws(() => new WebAssembly.Module(bytes(name+'.lazy')),/data segment index/i)
}
for (const name of ['clang','busybox']) {
  const raw=bytes(name+'.wirm'), normalized=bytes(name+'.normalized')
  assert(WebAssembly.validate(raw))
  const off=raw.findIndex((b,i)=>b!==normalized[i])
  assert.equal(raw.length,normalized.length+3)
  assert.equal(raw.subarray(off,off+3).toString('hex'),'050100')
  assert(raw.subarray(off+3).equals(normalized.subarray(off)))
  assert.throws(()=>transform_user_module(raw,{inline:true,tlb:true}),/unsupported wasm section/)
}
for (const arm of ['waffle','fork','fixed']) {
  const m = new WebAssembly.Module(bytes('join.'+arm))
  const memory = new WebAssembly.Memory({initial:1,maximum:1,shared:true})
  const {pick} = new WebAssembly.Instance(m,{env:{memory}}).exports
  for (const i of [1,0,1]) {
    assert.equal(pick(4,i),i?1:2)
    assert.equal(new Int32Array(memory.buffer)[1], i?1:2)
  }
}
console.log('Portal passive data failure, Wirm empty section and both arms of the WAFFLE join reproduced')
