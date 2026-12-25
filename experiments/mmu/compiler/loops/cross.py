"""Enable a guarded region to contain void blocks, if/else and early exits.
Every address producer is single use. Branch targets are adjusted in both arms.
SSA supplies only identities of successive scalar address operands.
"""
from pathlib import Path
from hashlib import sha256
import json,shutil
root=Path(__file__).resolve().parent
src=root.parent.parent/'models/rfields'
orig=(src/'dist/mmu.js').read_text()
plans={}
for name in ('rg','busybox','sqlite','clang'):
 b=(root/'../ssa/inputs'/f'{name}.wasm').read_bytes()
 plans[sha256(b).hexdigest()]=name
for mode in ('cross','ssa'):
 d=root/mode
 if not d.exists():shutil.copytree(src,d,symlinks=True)
 s=orig
 def sub(a,b):
  global s
  assert s.count(a)==1,a
  s=s.replace(a,b)
 sub("        let sites = 0, best",'''        const frames=[];
        let controls=0, aliases=0;
        let sites = 0, best''')
 sub('''            } else if (op===0x0d && false) {
                const depth=scan.u32();
                if (!stack.length || depth>=voidLabels.length || !voidLabels[voidLabels.length-1-depth]) break;
                stack.pop();
                events.push({at,end:scan.offset,depth,step});''','''            } else if (op===IF || op===2) {
                if(scan.byte()!==VOID || stack.length!==(op===IF?1:0))break;
                frames.push(op);stack.length=0;controls++;
            } else if (op===ELSE || op===END) {
                if(!frames.length || stack.length)break;
                if(op===ELSE){if(frames.at(-1)!==IF)break;}
                else frames.pop();
            } else if(op===0x0d) {
                const depth=scan.u32(), target=depth-frames.length;
                if(!stack.length || (target>=0 &&
                    (target>=voidLabels.length || !voidLabels[voidLabels.length-1-target])))break;
                stack.pop();controls++;
                // Internal targets have the same depth. External ones skip
                // one extra block in the fallback and two on the hit arm.
                if(target>=0)events.push({at,end:scan.offset,depth,target,step});''')
 sub("            if(sites>bases.size &&", "            if(!frames.length && sites>bases.size &&")
 sub("best={stop:scan.offset,step,size:events.length", "best={stop:scan.offset,step,controls,aliases,size:events.length")
 sub("branch(e.depth,debt+e.step-1)","branch(e.target,debt+e.step-1)")
 sub("        this.totals.groups++;",'''        this.totals.control=(this.totals.control||0)+Number(region.controls>0);
        this.totals.aliases=(this.totals.aliases||0)+region.aliases;
        this.totals.groups++;''')
 if mode=='ssa':
  # This controlled experiment uses an offline plan for immutable binaries.
  # It is never trusted for other input content or installed in the distro.
  s="""import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const known="""+json.dumps(plans)+""";
function plan(bytes) {
 const name=known[createHash('sha256').update(bytes).digest('hex')];
 return name?readFileSync(new URL('../../out/'+name+'.same',import.meta.url)):null;
}
"""+s
  sub("        this.options = options;","        this.options = options;this.same=plan(bytes);")
  sub('''                stack.push(changed.has(base)?0:{base,start:at,end:scan.offset});''','''                stack.push({base,start:at,end:scan.offset,changed:changed.has(base)});''')
  sub('                bases.add(addr.base);','''                if(sites && (addr.changed||addr.base!==firstBase)) {
                    if(!this.same || !(this.same[at>>>3] & (1<<(at&7))))break;
                    addr.base=firstBase;aliases++;
                }
                bases.add(addr.base);''')
 (d/'dist/mmu.js').write_text(s)
 p=d/'node_modules'
 if p.is_symlink():p.unlink()
 p.symlink_to('../node_modules',target_is_directory=True)
