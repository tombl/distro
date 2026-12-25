# maxmem.py WASM...: memory limits a module declares, in MiB
import sys
def leb(b,p):
    r=s=0
    while 1:
        x=b[p];p+=1;r|=(x&127)<<s;s+=7
        if x<128:return r,p
for f in sys.argv[1:]:
    b=open(f,'rb').read();p=8
    while p<len(b):
        i=b[p];n,q=leb(b,p+1)
        if i==5:
            c,o=leb(b,q);fl=b[o];mn,o=leb(b,o+1);mx=leb(b,o)[0] if fl&1 else None
            print('defined',mn/16,mx and mx/16,f[44:])
        if i==2:
            c,o=leb(b,q)
            for _ in range(c):
                l,o=leb(b,o);o+=l;l,o=leb(b,o);nm=b[o:o+l];o+=l;k=b[o];o+=1
                if k==0:_,o=leb(b,o)
                elif k==2:
                    fl=b[o];mn,o=leb(b,o+1);mx=None
                    if fl&1:mx,o=leb(b,o)
                    print('imported',mn/16,mx and mx/16,f[44:])
                elif k==1:
                    o+=1;fl=b[o];_,o=leb(b,o+1)
                    if fl&1:_,o=leb(b,o)
                elif k==3:o+=2
                else:o+=1;_,o=leb(b,o)
        p=q+n
