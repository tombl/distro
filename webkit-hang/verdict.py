# usage: verdict.py <stacks.txt>...  names the known WebKit functions on each thread and says whether a page has the shared-collection hang
import re,sys,collections
known={0x18f3106:'drainFromShared',0x18f36d5:'drain, waiting',0x18a1493:'marking helper',0x189e155:'runConcurrentPhase',0x18a056f:'collectInCollectorThread',0x18af887:'stopIfNecessarySlow',0x4f1d5b0:'waits for the message port lock',0x4f1d59f:'HOLDS the message port lock',0x4f1d376:'waits for the message port lock',0x2313ca7:'Memory.tryCreate',0x22d46bf:'atomic.wait32',0x22d4871:'atomic.wait64'}
def base(s):
    a={int(x,16) for x in re.findall(r'0x(\w+) in [^\n]*libWPEWebKit',s)}
    return collections.Counter(x-0x5c3886-0x2000000 for x in a if x&0xfff==0x886).most_common(1)[0][0]
for f in sys.argv[1:]:
    s=open(f).read(); s=s[s.index('Thread '):]; b=base(s); c=collections.Counter()
    for t in re.split(r'\n(?=Thread \d+ )',s):
        m=re.search(r'"([^"]*)"',t.split('\n')[0]); n=m[1] if m else '?'
        fr=[int(x,16)-b for x in re.findall(r'0x(\w+) in [^\n]*libWPEWebKit',t)]
        c[(n,' < '.join(known[x] for x in fr if x in known) or ('other' if fr else 'no WebKit frame'))]+=1
    inmark=sum(v for (n,w),v in c.items() if n=='HeapHelper' and 'drain' in w); waiting=sum(v for (n,w),v in c.items() if 'stopIfNecessarySlow' in w)
    ports=any('waits for the message port lock < HOLDS' in w for (n,w) in c)
    print(f, hex(b), 'MESSAGE PORT DEADLOCK' if ports else 'SHARED COLLECTION HANG' if inmark and waiting else 'not that hang', f'helpers marking={inmark} waiting for a collection={waiting}')
    for k,v in c.most_common(): 
        if 'Worker' in k[0] or 'Heap' in k[0] or 'ollector' in k[0]: print('  ',v,*k)
