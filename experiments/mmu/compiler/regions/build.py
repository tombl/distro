from pathlib import Path
import shutil
import sys
legacy='--legacy' in sys.argv
base=Path('models/ccv5' if legacy else 'models/native5')
for level,name in enumerate(['rbase','rfields','rpair']):
 d=Path('models')/(('l' if legacy else '')+name)
 if not d.exists():shutil.copytree(base,d,symlinks=True)
 s=Path('models/ccv5/dist/mmu.js' if legacy else 'models/v7/dist/mmu.js').read_text()
 if legacy and level:
  s=s.replace('class Writer {','class Writer {\n    copy(b,a,z) {return this.bytes(b.subarray(a,z));}')
 if level:
  s=s.replace('    body(input, index, code) {','    totals={groups:0,guards:0,covered:0,ordinary:0,exits:0,multi:0};\n'+Path('compiler/regions/region.js').read_text().replace('EXTENDED','true' if level==2 else 'false')+'\n    body(input, index, code) {')
  s=s.replace('        const joins = [];','        const joins = [], voidLabels = [];')
  s=s.replace('            if (op >= 0x28 && op <= 0x3e) {','''            if(op===0x1f)voidLabels.push(false);else if(op===2 || op===3 || op===4 || op===6) voidLabels.push(this.bytes[input.offset]===VOID);
            else if(op===END || op===0x18)voidLabels.pop();
            if(inline && this.options.tlb && (op===0x20 || op===0x22)) {
                const r=this.region(at,end,limit-debt+1,voidLabels);
                if(r) {
                    this.emitRegion(flush(), r, pa, values, misses, branch, debt);
                    input.skip(r.stop-input.offset);
                    from=r.stop;
                    debt+=r.step-1;
                    continue;
                }
            }
            if (op >= 0x28 && op <= 0x3e) {
                this.totals.ordinary++;''')
  assert s.count('this.emitRegion(')==1
  s=s.replace('        return module.view();','''        if(this.bytes.length>1000000)console.error("REGION",this.bytes.length,module.length,JSON.stringify(this.totals));
        return module.view();''')
 (d/'dist/mmu.js').write_text(s)
