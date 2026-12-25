#!/usr/bin/env python3
"""split.py WASM...: optimized V8 code per function, split at the first out-of-line block (where the stack check branches to)."""
import re,subprocess,sys
def one(w):
    p=subprocess.Popen(["node","--no-liftoff","--no-wasm-lazy-compilation","--print-wasm-code","-e",'new WebAssembly.Module(require("fs").readFileSync(process.argv[1]))',w],stdout=subprocess.PIPE,text=True,errors="replace")
    out={};n=None
    for l in p.stdout:
        if l.startswith("name: "): n=l[6:].strip(); size=None; hot=None
        elif l.startswith("Instructions (size"): size=int(re.search(r"size = (\d+)",l)[1])
        elif n and size and hot is None and " jna " in l:
            m=re.search(r"\+0x([0-9a-f]+)>",l); hot=int(m[1],16) if m else None
            if hot: out[n]=(hot,size)
        elif l.startswith("index: "): idx=l
        if n and l.startswith("--- End code") :
            out.setdefault(n,(size,size)) if size else None; n=None
    return out
for w in sys.argv[1:]:
    o=one(w); h=[v for k,v in o.items() if not k.startswith(("resume.","wasm-to","js-to"))]; c=[v for k,v in o.items() if k.startswith("resume.")]
    print(f"{w.split('/')[-1]:14} functions {len(h):5} in-line {sum(x[0] for x in h):9} out-of-line {sum(x[1]-x[0] for x in h):9} | resume copies {sum(x[1] for x in c):9}",flush=True)
