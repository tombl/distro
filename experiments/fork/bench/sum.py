import json,sys,collections
D=collections.defaultdict(list)
for l in open(sys.argv[1]):
    j=json.loads(l)
    if not j['ok'] or not j['c']: print("BAD",j['w'],j['arm'],j.get('log','')[-200:]); continue
    D[(j.get('engine','node')+' ' if 'engine' in j else '')+j['w']].append(j)
K=[('instructions','instr'),('cycles','cycles'),('frontend_retired.l1i_miss','L1i miss'),('l2_rqsts.code_rd_miss','L2 code miss'),('icache_data.stalls','i$ stall cyc'),('itlb_misses.walk_completed','iTLB walks')]
print(f"{'workload':20}{'arm':8}"+''.join(f"{n:>22}" for _,n in K))
for w,js in D.items():
    b=js[0]['c']; n=len(js[0]['ms'])-len(js[0]['ms'])//2
    for i,j in enumerate(js): print(f"{w:20}{j['arm']+('*' if i and j['arm']=='base' else ''):8}"+''.join(f"{j['c'][k]/n/1e6:13.2f}M {100*(j['c'][k]/b[k]-1):+6.1f}%" for k,_ in K))
