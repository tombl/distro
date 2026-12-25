"""Replace just the two test binaries in the previously verified initramfs."""
import mmap,sys,subprocess as sp,os,hashlib,re
from pathlib import Path
W=Path('/home/me/lowland-mmu')
ref=b'7ccaeb7542157689825599e66c94c8994fa6cf2e6c92d0ebdb8fac0f768a38b8  hello.o'
def align(n):return (n+3)&~3
def inject(m,o,arm):
  off=0
  jobs={b'usr/bin/clang':'clang',b'bin/busybox':'busybox'}
  while True:
   assert m[off:off+6]==b'070701'
   h=m[off:off+110]
   size=int(h[54:62],16)
   ns=int(h[94:102],16)
   name=m[off+110:off+109+ns].removeprefix(b'./')
   start=align(off+110+ns)
   end=align(start+size)
   if name in jobs:
    mod=jobs.pop(name)
    original=Path('inputs/'+mod+'.wasm').read_bytes()
    assert m[start:start+size]==original
    path=Path('out/'+mod+'.'+arm)
    body=path.read_bytes() if arm!='source' else original
    o.write(h[:54]+('%08x'%len(body)).encode()+h[62:])
    o.write(m[off+110:start]);o.write(body);o.write(bytes(-len(body)%4))
   else:o.write(memoryview(m)[off:end])
   off=end
   if name==b'TRAILER!!!':break
  assert not jobs
  o.write(bytes(-o.tell()%512))
for arm in sys.argv[1:]:
 img=Path('out/smoke.cpio')
 with open(W/'compiler/plan/one.cpio','rb') as f,mmap.mmap(f.fileno(),0,access=mmap.ACCESS_READ) as m,img.open('wb') as o:inject(m,o,arm)
 r=sp.run(['taskset','-c','0,2,4,6','timeout','95','node','models/test.mjs',str(img.resolve()),'4'],cwd=W,env={**os.environ,'MODEL':'v7'},stdout=sp.PIPE,stderr=sp.STDOUT)
 Path('logs/boot-'+arm).write_bytes(r.stdout)
 print(arm, r.returncode,'PASS' if r.returncode==0 and ref in r.stdout and b'RESULT=0' in r.stdout else 'FAIL',flush=True)
 img.unlink()
