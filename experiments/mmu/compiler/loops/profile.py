from pathlib import Path
import shutil
root=Path(__file__).resolve().parent
src=root.parent.parent/'models/rbase'
dst=root/'prof'
if not dst.exists():shutil.copytree(src,dst,symlinks=True)
link=dst/'node_modules'
if link.is_symlink():link.unlink()
link.symlink_to('../node_modules',target_is_directory=True)
s=(src/'dist/mmu.js').read_text()
def inject(needle,text):
 global s
 assert s.count(needle)==1,needle
 s=s.replace(needle,text)
inject('    body(input, index, code) {','''    counter=0;
    count(w) {
        const k=4*this.counter++;
        w.i32(0).i32(0).op(0x28,0x42,1).u32(k).i32(1).op(ADD,0x36,0x42,1).u32(k);
    }
    body(input, index, code) {''')
inject('                emit(flush(), scalar(op), input.u32());','''                const w=flush(); this.count(w);
                emit(w, scalar(op), input.u32());''')
inject('            else if (op === 0x3f) {','''            else if(op===LOOP) {
                const w=flush();
                this.count(w);
                input.skip_leb();
                w.copy(this.bytes,at,input.offset);
                this.count(w);
            }
            else if (op === 0x3f) {''')
inject('        for (const id of [4, 13]) {','''        exports.out.name("__dynamic").op(2,1);exports.count++;
        exports.out.name("__dynamic_size").op(3).u32(this.extra_globals+this.imported_globals+globals.count++);
        exports.count++;
        globals.out.op(I32,0).i32(this.counter).op(END);
        for (const id of [4, 5, 13]) {
            if (id===5){
                module.op(5).blob(new Writer().op(1,0).u32(Math.ceil(this.counter/16384)).view());
                continue;
            }''')
(dst/'dist/mmu.js').write_text(s)
s=(src/'dist/worker.js').read_text()
assert s.count("syscall: kernel_instance.exports.syscall,")==1
s='import {writeFileSync} from "node:fs";\n'+s.replace('syscall: kernel_instance.exports.syscall,','''syscall: (n,...args)=>{
                    if(n===93 || n===94) {
                      const e=instance.exports;
                      if (e.__dynamic_size.value>40000) {
                        const data=new Uint32Array(e.__dynamic.buffer,0,e.__dynamic_size.value);
                        let count=0;
                        for(const x of data)count+=x;
                        const name=process.env.HIST+'/'+data.length+'-'+count+'-'+Date.now();
                        writeFileSync(name,new Uint8Array(data.buffer,0,data.byteLength));
                        console.error("HIST",name);
                      }
                    }
                    return kernel_instance.exports.syscall(n,...args);
                },''')
(dst/'dist/worker.js').write_text(s)
