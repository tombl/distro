# Lists a linked wasm's functions as `nm -n` lines: by table index (what a function pointer holds), and by index in the function space (what a stack trace shows).
import sys
b=open(sys.argv[1],'rb').read(); p=8
def u(p):
    r=s=0
    while 1:
        x=b[p];p+=1;r|=(x&127)<<s;s+=7
        if x<128:return r,p
def st(p):
    n,p=u(p);return b[p:p+n].decode(),p+n
names={};tab={};imp=0;nfn=0
while p<len(b):
    t=b[p];n,p=u(p+1);e=p+n;q=p
    if t==9:
        c,q=u(q)
        for _ in range(c):
            f,q=u(q); assert f==0,f
            assert b[q]==0x41;o,q=u(q+1);assert b[q]==0x0b;q+=1
            k,q=u(q)
            for i in range(k):
                x,q=u(q);tab[o+i]=x
    if t==3: nfn,_=u(q)
    if t==0:
        nm,q=st(q)
        if nm=='name':
            while q<e:
                i=b[q];l,q=u(q+1);z=q+l
                if i==1:
                    c,r=u(q)
                    for _ in range(c):
                        k,r=u(r);v,r=st(r);names[k]=v
                q=z
    p=e
ok=lambda s:all(c.isalnum() or c in '_.$' for c in s) and len(s)<500
seen=set()
with open('/tmp/ks.table','w') as f:
    for i in sorted(tab):
        if tab[i] in names and ok(names[tab[i]]): f.write('%08x T %s\n'%(i,names[tab[i]]))
with open('/tmp/ks.all','w') as f:
    for i in sorted(names):
        if ok(names[i]): f.write('%08x T %s\n'%(i+1,names[i]))
print('table entries',len(tab),'max index',max(tab),'functions',nfn,'named',len(names),'raw name bytes',sum(map(len,names.values())))
