from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent
workbench=root.parent.parent
def create(name,src='rfields',loops=True):
    source=workbench/'models'/src
    dst=root/name
    if not dst.exists():shutil.copytree(source,dst,symlinks=True)
    s=(source/'dist/mmu.js').read_text()
    def inject(needle,text):
        nonlocal s
        assert s.count(needle)==1,needle
        s=s.replace(needle,text)
    if loops:
        inject('    body(input, index, code) {',(root/'strip.js').read_text().replace('STRIP','32')+'\n    body(input, index, code) {')
        inject('            globals.out.op(I32, 1).i32(this.interval)','            this.budget=budget;\n            globals.out.op(I32, 1).i32(this.interval)')
        inject('                const due = debt >= limit', '''                if(op===LOOP && inline && this.options.tlb) {
                    const strip=this.scanLoop(at,end);
                    if(strip) {
                        this.strip(flush(),strip,pa,values,misses,branch);
                        input.skip(strip.stop-input.offset);
                        from=strip.stop;
                        debt=strip.ops.length+1;
                        continue;
                    }
                }
                const due = debt >= limit''')
    (dst/'dist/mmu.js').write_text(s)
if __name__=='__main__':create('chunk')
