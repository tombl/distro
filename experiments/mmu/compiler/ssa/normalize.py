from pathlib import Path
import sys
def leb(b,i):
 x=0;n=0
 while True:
  c=b[i];i+=1
  x|=(c&127)<<n
  if c<128:return x,i
  n+=7
def without_empty_mem(b):
 i=8
 while i<len(b):
  start=i
  n,i=leb(b,i+1)
  if b[start]==5:
   assert n==1 and b[i]==0
   return b[:start]+b[i+1:]
  i+=n
 raise ValueError("no empty memory section")
for name in sys.argv[1:]:
 b=Path('out/'+name+'.wirm').read_bytes()
 out=without_empty_mem(b)
 Path('out/'+name+'.normalized').write_bytes(out)
