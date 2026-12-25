// Reuse saved scalar execution counts. Weighted static sites are potential
// savings on successful probes. A slow arm still makes its original accesses.
import{readFileSync,writeFileSync}from'node:fs';
import{pathToFileURL}from'node:url';
import{createHash}from'node:crypto';
import{strict as assert}from'node:assert';
const data={};
for (const m of ['rfields','chunk','cross','ssa']){
 const file=(m==='rfields'?'../../models/':'./')+m+'/dist/mmu.js';
 const src=readFileSync(file,'utf8')
  .replace('"./wasm_binary.js"',JSON.stringify(pathToFileURL(file.replace('mmu.js','wasm_binary.js')).href))
  .replaceAll('import.meta.url',JSON.stringify(pathToFileURL(file).href))
  .replace('this.totals.groups++;','globalThis.regionStats(region);this.totals.groups++;')
  .replace('this.totals.strips=', 'globalThis.stripStats(r);this.totals.strips=');
 const {transform_user_module:emit}=await import('data:text/javascript;base64,'+Buffer.from(src).toString('base64'));
 for(const n of ['rg','busybox','sqlite','clang']){
  const hits=new Map();
  for(const row of readFileSync('out/'+n+'.ops','utf8').split('\n')){
   if(!row || row[0]==='F')continue;
   const first=row.indexOf(' '), x=Number(row.slice(first+1,row.indexOf(' ',first+1)));
   if(x>=40 && x<=62){
     const [pc,,,cnt]=row.split(' ',4).map(Number);if(cnt)hits.set(pc,cnt)
   }
  }
  const stats={sites:0,saved:0,guarded:0,aliasSites:0,stripSites:0,checks:0};
  for(const v of hits.values())stats.sites+=v;
  globalThis.regionStats=r=>{
    const mem=r.events.filter(e=>e.access);
    const guard=hits.get(mem[0].at)||0;
    stats.checks+=guard;
    for(const e of mem){
      const w=hits.get(e.at)||0;stats.guarded+=w;
      assert(w<=guard);
      if(e!==mem[0])stats.saved+=w;
      if(r.aliases)stats.aliasSites+=w;
    }
  };
  globalThis.stripStats=r=>{
    for(const o of r.ops)if(o.access)stats.stripSites+=hits.get(o.pc)||0;
  };
  const code=emit(readFileSync('../ssa/inputs/'+n+'.wasm'),{inline:true,tlb:true});
  stats.bytes=code.length;
  stats.sha=createHash('sha256').update(code).digest('hex');
  assert.equal(stats.guarded-stats.checks,stats.saved);
  assert(stats.guarded>0);
  data[n]??={};data[n][m]=stats;
  console.log(n,m,JSON.stringify(stats));
  writeFileSync('out/coverage.json',JSON.stringify(data,null,2)+'\n');
 }
}
