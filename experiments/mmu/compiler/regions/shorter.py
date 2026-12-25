from pathlib import Path
import shutil,mmap,sys
kind=sys.argv[1] if len(sys.argv)>1 else "stock"
assert kind in ("stock","mmu")
r=Path(__file__).parent
for n in [2,3,4]:
 to=r/f'{kind}-short{n}.cpio'
 shutil.copyfile(r/f'{kind}-make.cpio',to)
 with to.open('r+b') as fp, mmap.mmap(fp.fileno(),0) as buf:
  # Keep the exact same configured tree and ten working directories.
  # Shorten only the measured loop and the matching verification loop.
  old=b'for i in 1 2 3 4 5 6 7 8 9 10;do'
  new=(b'for i in '+b' '.join(str(i).encode() for i in range(1,n+1))+b';do').ljust(len(old))
  begin=buf.find(b'echo COUNT_START\n for i in')
  assert begin!=-1 and buf[begin:begin+700].count(old)==2
  buf[begin:begin+700]=buf[begin:begin+700].replace(old,new)
