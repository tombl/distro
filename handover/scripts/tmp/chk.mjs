import {readFileSync,writeFileSync} from "node:fs"; import {execFileSync} from "node:child_process";
let bad=0;
for (const c of ["\\p{L}","\\P{L}","\\p{sc=Han}","\\p{Cc}","\\p{XID_Continue}"]) for (const w of [c,`[a${c}_]`]) {
 writeFileSync("/tmp/pp.js",`export default /^${w}$/u`); const a=new RegExp(`^${w}$`,"u");
 execFileSync("node",["/home/user/workspace/wt-node/experiments/code/properties.mjs","/tmp/pp.js"]);
 const src=readFileSync("/tmp/pp.js","utf8"); if(/\\p/i.test(src)) bad++;
 const b=new RegExp(src.slice(src.indexOf("/")+1,-2),"u");
 for(let i=0;i<0x110000;i++) if(a.test(String.fromCodePoint(i))!==b.test(String.fromCodePoint(i))) bad++;
} console.log("mismatches",bad);
