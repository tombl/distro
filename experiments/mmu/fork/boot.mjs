import {bootMachine,bootConsole,entropyDevice,consoleDevice} from '../smp-pkg/dist/index.js';
import {readFileSync} from 'node:fs';
let buf='',m,ok=false;
const out=()=>new WritableStream({write(chunk){
 const s=new TextDecoder().decode(chunk);process.stdout.write(s);buf+=s;
 if(buf.match(/RESULT=\d+[\r\n]/)){ok=buf.includes('RESULT=0');m.close()}
}});
m=await bootMachine({cpus:Number(process.argv[3]),initcpio:readFileSync(process.argv[2]),args:['quiet'],plugins:[bootConsole(out()),consoleDevice(null,out()),entropyDevice()]});
await m.closed; if(!ok)process.exitCode=1;
