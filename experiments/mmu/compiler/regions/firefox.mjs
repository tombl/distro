import {readFileSync,writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {openBrowser} from '../../distro/packages/browser-tests/bench.js';
const [engine,model,init]=process.argv.slice(2);
const browser=await openBrowser(engine,pathToFileURL('models/'+model+'/dist/index.js'),readFileSync(init));
try{
 let seen=0;
 browser.page.on("console", entry=>{
    const op=entry.text();
    if(op===(seen===0?"pmu-enable":seen===1?"pmu-disable":null)){
       writeFileSync(process.env.CONTROL,op.slice(4)+"\n");
       seen++;
    }
 });
 console.log(browser.version,model,init)
 const result=await browser.page.evaluate(async(deadline)=>{
    const {bootMachine,bootConsole,consoleDevice,entropyDevice}=await import('/dist/index.js');
    const initcpio=new Uint8Array(await (await fetch('/boot.cpio')).arrayBuffer());
    let text='',machine,phase=0;
    const output=()=>new WritableStream({write(chunk){
       const s=new TextDecoder().decode(chunk);
       text+=s;
       if(!phase&&text.includes("COUNT_START")){console.log("pmu-enable");phase++}
       if(phase===1&&text.includes("COUNT_END")){console.log("pmu-disable");phase++}
       if(/RESULT=\d+[\r\n]/.test(text))machine.close();
    }});
    machine=await bootMachine({cpus:4,initcpio,args:['quiet'],plugins:[bootConsole(output()),consoleDevice(null,output()),entropyDevice()]});
    const limit=setTimeout(()=>machine.close(),deadline);
    try{await machine.closed}finally{clearTimeout(limit)}
    return text;
 },Number(process.env.GUEST_DEADLINE_MS||360000));
 console.log(result.trim());
 if(seen!==2)throw Error('counter markers '+seen);
 if(!result.includes('RESULT=0'))process.exitCode=1
}finally{await browser.close()}
