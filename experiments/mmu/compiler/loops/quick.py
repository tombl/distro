from pathlib import Path
from statistics import median
import re,math
def sample(stems,cmd):
 vals=[];counts=[];med=[]
 for s in stems:
  base=Path('logs/'+s)
  log=base.with_suffix('.log').read_text()
  if 'RESULT=0' not in log: continue
  t=[int(v)/1000 for v in re.findall(r'TIMING '+cmd+r' \d+ (\d+)',log)]
  med.append(median(t))
  vals.extend(t)
  counts.append([int(l.split(',')[0])/len(t)/1e6 for l in base.with_suffix('.stat').read_text().splitlines() if ',,cpu_core/' in l])
 if not vals:return
 print(stems[0],len(vals),round(median(vals),3),round(sorted(vals)[math.ceil(len(vals)*.9)-1],3),[round(x,2) for x in med],[round(sum(c)/len(c),2) for c in zip(*counts)])
for ng in [['s1','s2'],['f3','f4']]:
 for a in ('basehot','loophot'):sample([a+'-'+b for b in ng],'search')
for a in ['rbase','rfields','strip','rpair','cross','ssa']:
 sample([a+'-'+b for b in ['1','2','3'] if Path('logs/'+a+'-'+b+'.log').exists()],'parse')
