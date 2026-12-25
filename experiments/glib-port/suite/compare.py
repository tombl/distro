# Compares guest results with native ones: compare.py [guest-tests.ts output]...
import json,os,re,sys
nat={}
for f in ['testlog.json','failing-unstable_tests.json']:
    for l in open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'../results/native',f)):
        d=json.loads(l); o=d.get('stdout') or ''; n=d['name'].split(':')[-1].strip()
        nat[n]=(d['result'],len(re.findall(r'^\s*ok ',o,re.M)))
g={}
for f in sys.argv[1:]:
    for l in open(f):
        p=l.rstrip().split('\t')
        if len(p)==6 and p[0]!='hang': g[p[1]]=(p[0],int(p[2]))
same=0;diff=[]
for n,(s,ok) in sorted(g.items()):
    if n not in nat: diff.append((n,s,ok,'NOT-NATIVE')); continue
    ns,nok=nat[n]
    np=ns in('OK','SKIP'); gp=s in('0','77')
    if np==gp and (nok==ok): same+=1
    else: diff.append((n,s,ok,ns,nok))
print('programs',len(g),'same',same,'pass',sum(s in('0','77') for s,_ in g.values()), 'cases guest',sum(o for _,o in g.values()),'native same programs',sum(nat[n][1] for n in g if n in nat))
for d in diff: print(*d)
print('only native:',' '.join(sorted(set(nat)-set(g)))[:3000])
