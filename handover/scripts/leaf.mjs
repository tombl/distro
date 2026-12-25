import {readFileSync} from "node:fs"; import {gunzipSync} from "node:zlib";
const sums=new Map();
for (const {process:n,path,units,amount} of JSON.parse(gunzipSync(readFileSync(process.argv[2]))).reports){
 if(units||!/^explicit/.test(path)||!/localhost/.test(n))continue;
 const p=path.replace(/0x[0-9a-f]+/gi,"*").replace(/worker\([^)]*\)/g,"worker").replace(/class\(([^,)]*)[^)]*\)/g,"class $1").replace(/\(.*?\)/g,"").split("/");
 const k=p.length>5?[...p.slice(0,2),"…",...p.slice(-3)].join("/"):p.join("/");
 const s=sums.get(k)??[0,0];sums.set(k,[s[0]+amount,s[1]+1,Math.max(s[2]??0,amount),path]);}
for(const [k,[b,c,m,ex]] of [...sums].sort((a,b)=>b[1][0]-a[1][0]).slice(0,14))console.log((b/2**20).toFixed(0),c,"max",(m/2**20).toFixed(0),k,"| e.g.",ex.slice(0,260));
