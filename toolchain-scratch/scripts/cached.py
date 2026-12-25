# Usage: cached.py <file of .drv paths>. Which of #588's own outputs does linuxwasm.cachix.org have?
import json,subprocess,sys,urllib.request,urllib.error,concurrent.futures as cf
roots=[l.strip().removesuffix('^*') for l in open(sys.argv[1]) if l.strip()]
j=json.loads(subprocess.run(['nix','derivation','show','--recursive',*roots],capture_output=True,text=True).stdout)
j=j.get('derivations',j); items=[]
for d,v in j.items():
    for o,x in v['outputs'].items():
        p=x.get('path')
        if p: items.append((d if d.startswith('/') else '/nix/store/'+d,o,p if p.startswith('/') else '/nix/store/'+p))
def has(host,p):
    h=p.split('/')[3][:32]
    for _ in range(3):
        try: return urllib.request.urlopen(urllib.request.Request(f'https://{host}/{h}.narinfo',headers={'User-Agent':'curl/8'}),timeout=15).status==200
        except urllib.error.HTTPError as e:
            if e.code in (404,): return False
        except Exception: pass
    return None
with cf.ThreadPoolExecutor(32) as ex:
    lw=list(ex.map(lambda i:has('linuxwasm.cachix.org',i[2]),items))
    no=[i for i,h in zip(items,lw) if not h]
    nx=dict(zip([i[2] for i in no],ex.map(lambda i:has('cache.nixos.org',i[2]),no)))
json.dump([[d,o,p,h,nx.get(p)] for (d,o,p),h in zip(items,lw)],open('/tmp/cached.json','w'))
print(len(items),'outputs;',sum(h is True for h in lw),'in linuxwasm;',sum(h is None for h in lw),'unknown;',sum(1 for i in no if not nx[i[2]]),'in neither')
