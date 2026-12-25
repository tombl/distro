const g=new AbortController();
for(let r=0;r<4;r++){for(let i=0;i<50000;i++){const o=new AbortController();const s=AbortSignal.any([g.signal,o.signal]);const f=()=>{};s.addEventListener("abort",f,{once:true});s.removeEventListener("abort",f);}
await new Promise(r=>setTimeout(r,50));global.gc();await new Promise(r=>setTimeout(r,50));global.gc();console.log(process.version,(process.memoryUsage().heapUsed/1e6).toFixed(1))}
