import fs from "node:fs";
for (const f of process.argv.slice(2)) { const m=new WebAssembly.Module(fs.readFileSync(f));
 fs.writeFileSync(`/tmp/logs/${f.split("/")[2]}.abi`, [...WebAssembly.Module.imports(m).map(i=>`import ${i.module}.${i.name} ${i.kind}`),...WebAssembly.Module.exports(m).map(e=>`export ${e.name} ${e.kind}`)].sort().join("\n")+"\n"); }
