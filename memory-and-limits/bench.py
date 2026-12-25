import statistics as st,collections,sys
d=collections.defaultdict(list)
for l in open('/tmp/bench.log',errors='replace'):
    p=l.split()
    if 'BENCH' in p: i=p.index('BENCH'); d[p[i+1],p[1]].append(float(p[i+2]))
for m in dict.fromkeys(k[0] for k in d):
    for k in ('v_wasm','v_old','v_switch','v_entry','v_final','v_exec'):
        v=d.get((m,k))
        if v: print(f'{m:12} {k:9} median {st.median(v):9.2f}  [{min(v):.2f} - {max(v):.2f}] n={len(v)}')
