#!/usr/bin/env python3
# Stands in for bin/wasm-ld: links with the new and the unmodified lld, and logs whether output, exit code and stderr match.
import sys,subprocess,os,hashlib,tempfile
a=sys.argv[1:]; L='/home/user/lld-bins/'
if any(x in('-T','--script') or x.startswith('--script=') for x in a): os.execv(L+'new/wasm-ld',['wasm-ld']+a)
out=None
for i,x in enumerate(a):
    if x=='-o' and i+1<len(a): out=(i+1,'',a[i+1])
    elif x.startswith('--output='): out=(i,'--output=',x[9:])
    elif x.startswith('-o') and len(x)>2 and not x.startswith('-o='): out=(i,'-o',x[2:])
def rd(p):
    try: return hashlib.sha256(open(p,'rb').read()).hexdigest()
    except OSError: return None
data=b''
b=list(a); t=None
if out and out[2]!='/dev/null':
    # Same path for both: it may appear in the output.
    pass
def run(which):
    if out and out[2] not in('/dev/null','-') and os.path.isfile(out[2]): os.remove(out[2])
    r=subprocess.run([L+which+'/wasm-ld']+a,stdin=subprocess.DEVNULL,capture_output=True)
    h=rd(out[2]) if out and out[2] not in('/dev/null','-') else None
    if h and which=='base': os.remove(out[2])
    return r.returncode,r.stdout,r.stderr.replace(L.encode()+which.encode(),b''),h
B=run('base'); N=run('new')
same=B==N
why='' if same else ' WHY rc %s/%s err %s hash %s '%(B[0],N[0],B[2]==N[2],B[3]==N[3])+repr((B[2][:200],N[2][:200]))
if '--help' in a or '-help' in a: same=True
with open('/tmp/cmp-ld.log','a') as f: f.write(('SAME ' if same else 'DIFF ')+('file ' if N[3] else 'nofile ')+os.getcwd()+' '+' '.join(a)+why+'\n')
sys.stdout.buffer.write(N[1]); sys.stderr.buffer.write(N[2]); sys.exit(N[0])
