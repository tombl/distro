const ts=require(process.argv[2]+"/extensions/node_modules/typescript/lib/typescript.js"),path=require("path");
const root=process.argv[3];const c=ts.getParsedCommandLineOfConfigFile(root+"/tsconfig.json",{noEmit:true},{...ts.sys,onUnRecoverableConfigFileDiagnostic:d=>console.log("cfg",d.messageText)});
console.log("ts",ts.version,"files",c.fileNames.length,"cfg errors",c.errors.map(e=>e.code).join());
const t=Date.now();const p=ts.createProgram(c.fileNames,c.options);const f=p.getSourceFile(root+"/src/machine/index.ts");
const all=[...p.getSyntacticDiagnostics(f),...p.getSemanticDiagnostics(f)];console.log("index.ts",all.length,all.map(d=>d.code+"@"+f.getLineAndCharacterOfPosition(d.start).line).join(" "));
const every=ts.getPreEmitDiagnostics(p);console.log("all",every.length,"hash",require("crypto").createHash("md5").update(every.map(d=>d.code+":"+(d.file?path.relative(root,d.file.fileName):"")+d.start).join()).digest("hex"));
console.error("ms",Date.now()-t);
