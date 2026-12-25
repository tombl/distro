import json,sys,collections
d=json.load(open(sys.argv[1])); M=2**20
for e in d['events']:
    if e.get('ph') not in ('v','V') or e['pid']!=d['pid']: continue
    al=e['args']['dumps'].get('allocators',{})
    def g(k,f='size'): 
        x=al.get(k,{}).get('attrs',{}).get(f); return int(x['value'],16)/M if x else None
    print('allocators',len(al))
    for k in sorted(al):
        if k.count('/')<=2 and (g(k) or 0)>=3: print('%-70s size %8.1f'%(k[:70],g(k)),{f:round(g(k,f),1) for f in al[k]['attrs'] if al[k]['attrs'][f].get('units')=='bytes' and f!='size'})
