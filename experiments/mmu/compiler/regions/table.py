from results import run
d,hashes=run(quiet=True)
for task in ['parse','make']:
 for eng in ['node','firefox']:
  for k,label in [('ccstock','NOMMU'),('lrbase','Per access'),('lrfields','One base'),('lrpair','Two bases and exits')]:
   name=f'{task}-{eng}-{k}'
   if name not in d:continue
   t=d[name]
   timing=(f"{t['p50']:,.0f} / {t['p90']:,.0f} / {t['max']:,.0f}" if t['n']==10 else ' and '.join(f'{v:,.0f}' for v in t['samples_ms'])+' (n = 2)')
   print(f"| {eng.capitalize()} | {label} | {timing} | "+(f"{t['insperbyte']:,.0f}" if task=='parse' else f"{t['insB']:.2f}")+f" | {t['ipc']:.2f} | {t['icache']:.1f}% | {t['loadbound']:.1f}% |")
print(hashes)
