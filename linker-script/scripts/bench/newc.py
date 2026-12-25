import sys
o=sys.stdout.buffer; ino=[1]
def pad(b): return b+b'\0'*(-len(b)%4)
def ent(n,mode,d=b''):
    n=n.encode()+b'\0'; ino[0]+=1
    o.write(pad(b'070701'+b''.join(b'%08X'%x for x in(ino[0],mode,0,0,1,0,len(d),0,0,0,0,len(n),0))+n)+pad(d))
ent('dev',0o40755); ent('init',0o100755,open(sys.argv[1],'rb').read()); ent('TRAILER!!!',0)
