# Groups the samples of a PERF=FILE profile (typescript.mjs) by what the guest was doing:
#   python3 profile.py FILE /tmp/perf-PID.map
# Run Chrome with JS_FLAGS=--perf-basic-prof; perf script names the map in its output.
import bisect, collections, re, subprocess, sys
m={}
for l in open(sys.argv[2],errors='replace'):
    p=l.rstrip('\n').split(' ',2)
    if len(p)==3: m[int(p[0],16)]=(int(p[1],16),p[2])
k=sorted(m)
def look(a):
    i=bisect.bisect_right(k,a)-1
    return m[k[i]][1] if i>=0 and a<k[i]+m[k[i]][0] else None
G=collections.defaultdict(collections.Counter); tot=0; cnt=0
for l in subprocess.run(['perf','script','-i',sys.argv[1],'-F','period,ip,sym,dso'],capture_output=True,text=True).stdout.splitlines():
    f=l.split(None,2)
    if len(f)<2: continue
    w=int(f[0]); a=int(f[1],16); r=f[2]; tot+=w; cnt+=1
    n=look(a)
    if n is None and r.startswith('JS:'): n=r.rsplit(' (/tmp',1)[0]
    if n is None: g,n=('Chrome C++',hex(a&~0xfff)) if 'chrome' in r else ('libc/other',r)
    elif not n.startswith('JS:'): g='Chrome builtin'
    elif 'wasm-function[0]-0' in n: g='optimized chunks '+n.rsplit('-',1)[1]
    elif 'localhost' in n: g='page JS'
    elif re.search(r'Builtins_\w*Handler\(',n) and not re.search('IC|Lookup',n) or 'InterpreterEntry' in n: g='guest V8 interpreter handlers'
    elif 'Builtins_' in n: g='guest V8 other builtins'
    elif re.search('v8_Call|EnterInterp',n): g='guest V8 call glue'
    elif re.search('Scaveng|Mark|Sweep|Heap|heap::|Evacuat|Visitor',n): g='guest V8 GC/heap'
    elif re.search('Pars|Scanner|AstValue|Bytecode|Scope|Ast|interpreter::',n): g='guest V8 parse + bytecode compile'
    elif 'compiler::' in n or 'maglev' in n or 'turboshaft' in n: g='guest V8 TurboFan'
    elif 'v8::' in n: g='guest V8 other C++'
    else: g='other wasm (kernel, libc, node)'
    G[g][n]+=w
print(cnt,'samples')
for g,c in sorted(G.items(),key=lambda x:-sum(x[1].values())):
    print('%5.1f%% %s'%(100*sum(c.values())/tot,g))
    for n,w in c.most_common(6): print('        %4.1f%% %s'%(100*w/tot,n[:110]))
