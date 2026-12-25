const P=WebGL2RenderingContext.prototype; const out=[]; let done=false, ids=0;
const show=x=>x===null?"null":x&&typeof x==="object"?x.constructor.name.replace("WebGL","")+(x.id??=++ids):x;
const ge=P.getError;
for (const k of Object.getOwnPropertyNames(P)) { const d=Object.getOwnPropertyDescriptor(P,k); if (typeof d.value!=="function"||k==="getError") continue;
  P[k]=function(...a){ const r=d.value.apply(this,a); if(!done){ out.push(k+"("+a.map(show).join(",").slice(0,100)+")"+(r&&typeof r==="object"?"="+show(r):"")); const e=ge.call(this); if(e){ done=true; out.push("ERROR "+e+" canvas "+this.canvas.width+"x"+this.canvas.height);} } return r; }; }
await CMD; await new Promise(r=>setTimeout(r,5000)); document.querySelector("#log").textContent+=out.slice(-90).join("\n");
