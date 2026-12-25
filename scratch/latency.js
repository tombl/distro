(async()=>{const c=document.querySelector("#screen"); c.focus(); const out=[]; const g=c.getContext("2d");
 for(let i=0;i<100;i++){ await new Promise(r=>setTimeout(r,100+Math.random()*50));
  const px=()=>g.getImageData(640,360,1,1).data[0]; const before=px(); const t=performance.now();
  const p=new Promise((ok,no)=>{demo.onpresent=(im,d,end)=>{ if(im.data[(360*1280+640)*4]!==before) ok(end-t)}; setTimeout(()=>ok(null),2000)});
  c.dispatchEvent(new KeyboardEvent("keydown",{code:"KeyA",bubbles:true})); const l=await p; demo.onpresent=undefined; out.push(l); c.dispatchEvent(new KeyboardEvent("keyup",{code:"KeyA",bubbles:true})); }
 const ok=out.filter(x=>x!==null).sort((a,b)=>a-b); return {ok:ok.length, p50:ok[ok.length>>1], p95:ok[Math.floor(ok.length*.95)], min:ok[0], max:ok.at(-1), log:demo.log.slice(-600)} })()
