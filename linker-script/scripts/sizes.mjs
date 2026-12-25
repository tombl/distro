import {readFileSync} from "node:fs"; import {gzipSync,brotliCompressSync,constants as c} from "node:zlib";
const br=b=>brotliCompressSync(b,{params:{[c.BROTLI_PARAM_QUALITY]:11,[c.BROTLI_PARAM_LGWIN]:24,[c.BROTLI_PARAM_SIZE_HINT]:b.length}}).length;
const f=process.argv.slice(2);
if(f[0]=="+"){const k=readFileSync(f[1]);for(const x of f.slice(2)){const b=Buffer.concat([k,readFileSync(x)]);console.log(x,"adds raw",b.length-k.length,"gzip",gzipSync(b,{level:9}).length-gzipSync(k,{level:9}).length,"brotli",br(b)-br(k));}}
else for(const x of f){const b=readFileSync(x);console.log(x,b.length,gzipSync(b,{level:9}).length,br(b));}
