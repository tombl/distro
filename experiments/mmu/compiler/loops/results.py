"""Verify warm-run logs, collect gross PMU counts per command and exact timings."""
from pathlib import Path
import statistics,math,json,re,sys

def stats(a):
 a=sorted(a)
 return dict(n=len(a),low=min(a),p50=statistics.median(a),p90=a[math.ceil(.9*len(a))-1],max=max(a))
def load(group,model,run):
 path=Path('logs')/(model+'-'+run)
 log=path.with_suffix('.log').read_text()
 assert 'RESULT=0' in log and 'Events enabled' in log and 'Events disabled' in log, path
 assert log.count('COUNT_START')==1 and log.count('COUNT_END')==1
 cmd='parse' if group=='clang' else 'search'
 n=6 if run=='w1' else 5 if cmd=='parse' else 12
 module='64642780' if cmd=='parse' else '3102858'
 expected=n+(10 if run=='w1' else 3 if cmd=='parse' else 2)
 assert log.count('LOAD '+module+' hit ')==expected,(path, expected)
 assert log.count('LOAD '+module+' cold ')==1
 if cmd=='search':
  for i in range(1,9):assert log.count(f'search-{i}.c:28367')==2,path
 batch=log.split('COUNT_START')[1].split('COUNT_END')[0]
 rows=[list(map(int,x.split()[2:])) for x in batch.splitlines() if x.startswith('TIMING '+cmd+' ')]
 assert len(rows)==n and all(row[0]==k and row[-1]==0 for k,row in enumerate(rows)),path
 counters={}
 for line in path.with_suffix('.stat').read_text().splitlines():
  if ',,cpu_core/' not in line:continue
  val,_,event,_,coverage,*_=line.split(',')
  assert float(coverage)>98
  counters[event.split('/')[1]]=int(val)
 assert len(counters)==8,path
 return dict(log=str(path)+'.log',ms=[v[1]/1000 for v in rows],spawn=[v[2]/1000 for v in rows],batch_events=counters)
def pool(group,model,prefix):
 boots=[load(group,model,prefix+str(i)) for i in ((1,) if prefix=='w' else (1,2))]
 times=sum((x['ms'] for x in boots),[])
 res=stats(times)
 res['spawn_ms']=statistics.median(sum((x['spawn'] for x in boots),[]))
 res['boot_medians']=[statistics.median(x['ms']) for x in boots]
 res['events_M']={k:sum(x['batch_events'][k] for x in boots)/len(times)/1e6 for k in boots[0]['batch_events']}
 res['boots']=boots
 return res
data={}
for group,models,prefix in [('rg-node',['basehot','chunkhot'],'v'),('rg-firefox',['basehot','chunkhot'],'b'),('clang',['rfields','cross','ssa','chunk'],'t')]:
 data[group]={}
 for m in models:
  if '--preview' in sys.argv and not Path(f'logs/{m}-{prefix}2.stat').exists():continue
  d=pool(group,m,prefix)
  data[group][m]=d
  print(group,m,*(round(d[k],2) for k in ('p50','p90','max','spawn_ms')),d['boot_medians'],[round(n,2) for n in d['events_M'].values()])
 if len(data[group])==len(models):
  ref=data[group][models[0]]
  for m,row in data[group].items():
   row['time_reduction_pct']=100*(1-row['p50']/ref['p50'])
   row['instruction_reduction_pct']=100*(1-row['events_M']['instructions']/ref['events_M']['instructions'])
   print(m,round(row['time_reduction_pct'],3),round(row['instruction_reduction_pct'],3))
if '--preview' in sys.argv:sys.exit()
data['steady']={a:pool('clang',a,'w') for a in ['rfields','cross','ssa','chunk']}
for fname in ('coverage','loops','reuse'):
 data[fname]=json.loads(Path('out/'+fname+'.json').read_bytes())
for n,r in data['coverage'].items():
 assert r['rfields']['sites']==data['loops'][n]['all']==data['reuse'][n]['all']
 if n!='clang':assert r['cross']['sha']==r['ssa']['sha']
 assert len({v['sites'] for v in r.values()})==1
 print(n,r['chunk']['stripSites'],r['cross']['saved']-r['rfields']['saved'],r['ssa']['saved']-r['cross']['saved'])
assert Path('logs/cases').read_text().count('PASS')==8
Path('out/results.json').write_text(json.dumps(data,indent=2)+'\n')

