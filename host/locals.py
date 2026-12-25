# locals.py WASM [REGEX]: the functions with the most locals, and those whose names match
import sys
b=open(sys.argv[1],'rb').read(); p=8
def leb(p):
    r=s=0
    while 1:
        c=b[p]; p+=1; r|=(c&127)<<s; s+=7
        if c<128: return r,p
names={}; fn=[]; imports=0
secs=[]
while p<len(b):
    i=b[p]; n,q=leb(p+1); secs.append((i,q,n)); p=q+n
for i,q,n in secs:
    if i==2:
        c,r=leb(q)
        for _ in range(c):
            l,r=leb(r); r+=l; l,r=leb(r); r+=l; k=b[r]; r+=1
            if k==0: _,r=leb(r); imports+=1
            elif k==2:
                f=b[r]; r+=1; _,r=leb(r)
                if f&1: _,r=leb(r)
            elif k==1:
                r+=1; f=b[r]; r+=1; _,r=leb(r)
                if f&1: _,r=leb(r)
            elif k==3: r+=2
            else: r+=1; _,r=leb(r)
    if i==10:
        c,r=leb(q)
        for x in range(c):
            sz,r=leb(r); s=r; d,t=leb(r); tot=0
            for _ in range(d): k,t=leb(t); t+=1; tot+=k
            fn.append((tot,sz,x)); r=s+sz
    if i==0:
        l,r=leb(q)
        if b[r:r+l]==b"name":
            r+=l
            while r<q+n:
                t=b[r]; sz,r=leb(r+1); e=r+sz
                if t==1:
                    c,r=leb(r)
                    for _ in range(c):
                        k,r=leb(r); l,r=leb(r); names[k]=b[r:r+l].decode(); r+=l
                r=e
for t,s,x in sorted(fn,reverse=True)[:6]: print(t,s,names.get(x+imports))
import re
for t,s,x in sorted(fn,reverse=True):
    n=names.get(x+imports) or ''
    if re.search(sys.argv[2] if len(sys.argv)>2 else '$^',n): print('match',t,s,x+imports,n)
