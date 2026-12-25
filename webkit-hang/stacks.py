import re,collections,sys
s=open(sys.argv[1]).read(); base=None
c=collections.Counter()
for b in re.split(r'\n(?=Thread \d+ )',s)[1:]:
    n=re.search(r'"([^"]*)"',b.split('\n')[0]); n=n and n[1]
    if n not in ('HeapHelper','WebCore: Worker','ollector Thread'): continue
    fr=[(m[1][-7:]) for m in re.finditer(r'^#\d+ +0x(\w+) in .*libWPEWebKit',b,re.M)]
    c[(n,len(fr),' '.join(fr[:9]))]+=1
for k,v in c.most_common(18): print(v,*k)
