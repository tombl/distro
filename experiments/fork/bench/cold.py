import json,glob,sys,statistics as S,collections
D=collections.defaultdict(list)
for f in sys.argv[1:]:
    for l in open(f):
        j=json.loads(l)
        if not j['ok']: print('BAD',f,j['w'],j['arm']); continue
        D[(j.get('engine','node'),j['w'],j['arm'])].append((j['c']['instructions']/1e6,j['c']['cycles']/1e6,j['c']['frontend_retired.l1i_miss']/1e6,j['ms'][0]))
for (e,w,a) in sorted(D):
    if a!='base': continue
    b,n=D[(e,w,'base')],D[(e,w,'new')]; print(f"{e:9}{w:9}"+''.join(f"  {nm} {S.median(x[i] for x in b):8.0f} -> {S.median(x[i] for x in n):8.0f} ({100*(S.median(x[i] for x in n)/S.median(x[i] for x in b)-1):+4.0f}%)" for i,nm in enumerate(['Minstr','Mcycles','M L1i miss','ms'])))
