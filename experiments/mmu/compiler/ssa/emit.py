"""Always read the original executable. Splice the first existing checked MMU strategy."""
from pathlib import Path
import shutil
w=Path('/home/me/lowland-mmu')
for mode in ['linear','ssa']:
 t=Path("out")/(mode+'-host')
 if not t.exists():
  shutil.copytree(w/'models/rfields',t,symlinks=True,ignore=shutil.ignore_patterns('node_modules'))
  (t/'node_modules').symlink_to(w/'distro/packages/kernel/node_modules')
 s=(w/'models/rfields/dist/mmu.js').read_text()
 assert s.count('bases.add(addr.base)')==1
 s="""import {makePlanner} from '../../../planner.mjs';
const plan = makePlanner('%s');
"""%mode+s
 s=s.replace('this.options = options;', '''this.options = options;
        this.pairSites=plan(bytes).sites;
        this.pairIndex=0;''')
 s=s.replace('const scan = new Cursor(this.bytes, start, end);','''const scan = new Cursor(this.bytes, start, end);''')
 s=s.replace('        let sites = 0, best', '''        // Only advance past bytes before this candidate. A declined region can
        // cause a new scan beginning inside the previous candidate.
        while(this.pairIndex<this.pairSites.length && this.pairSites[this.pairIndex]<start)this.pairIndex++;
        let cursor=this.pairIndex;
        let sites = 0, best''')
 s=s.replace('                bases.add(addr.base);','''                // Proof refers to this and the immediately preceding scalar site.
                // Both addresses must still be single-use local producers.
                // Everything else (rights, bounds, fallbacks, progress) is unchanged.
                if(sites) {
                    while(cursor<this.pairSites.length && this.pairSites[cursor]<at)cursor++;
                    if(this.pairSites[cursor]!==at) break;
                    addr.base=firstBase;
                }
                bases.add(addr.base);''')
 assert 'let cursor=this.pairIndex' in s
 (t/'dist/mmu.js').write_text(s)
s=(w/'compiler/regions/test.mjs').read_text()
s=s.replace("['rbase','rfields','rpair']","['linear-host','ssa-host']").replace("../../models/","./out/")
s=s.replace('(func (export "fields")','''(func (export "copy") (param i32 i32) (result i32)
 local.get 0 local.set 1
 local.get 0 i32.load local.get 1 i32.load offset=4 i32.add)
(func (export "join") (param i32 i32 i32) (result i32)
 local.get 0 local.set 1
 local.get 2 if nop else nop end
 local.get 0 i32.load local.get 1 i32.load offset=4 i32.add)
(func (export "diverge") (param i32 i32 i32) (result i32)
 local.get 2 if local.get 0 local.set 1 end
 local.get 0 i32.load local.get 1 i32.load i32.add)
(func (export "fields")''').replace('assert.equal(f.fields(P),12);','''assert.equal(f.copy(P,2*P),12);
  assert.equal(f.join(P,2*P,0),12);assert.equal(f.join(P,2*P,1),12);
  assert.equal(f.diverge(P,2*P,0),18);assert.equal(f.diverge(P,2*P,1),10);
  assert.equal(f.copy(2*P-4,P),24);
  assert.equal(f.fields(P),12);''')
Path("emit-test.mjs").write_text(s)
