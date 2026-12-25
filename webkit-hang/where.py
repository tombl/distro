# usage: where.py <lib> <offset>...  strings referenced near each return address, within its function (from .eh_frame via objdump boundaries)
import subprocess,re,sys,mmap
L=sys.argv[1]; f=open(L,'rb'); d=mmap.mmap(f.fileno(),0,prot=mmap.PROT_READ)
fde=subprocess.run(['bash','-c',f'cat /tmp/fde.txt'],capture_output=True,text=True).stdout.split('\n')
import bisect
r=sorted(tuple(int(x,16) for x in l.split()) for l in fde if l); st=[x[0] for x in r]
def s(a):
    if not (0<a<0x7f5f000): return None
    e=d.find(b'\0',a,a+200)
    if e<=a+3: return None
    b=d[a:e]
    return b.decode() if all(32<=c<127 or c==10 for c in b) else None
for o in sys.argv[2:]:
    o=int(o,16); i=bisect.bisect(st,o)-1; a,b=r[i]
    t=subprocess.run(['objdump','-d','--no-show-raw-insn',f'--start-address={a}',f'--stop-address={b}',L],capture_output=True,text=True).stdout
    out=[]
    for m in re.finditer(r'# ([0-9a-f]+)',t):
        x=s(int(m[1],16)); 
        if x and x not in out: out.append(x)
    print(hex(o),'in',hex(a),'size',b-a,'strings:',out[:14])
