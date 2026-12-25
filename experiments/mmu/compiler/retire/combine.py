from pathlib import Path
import math,statistics as st
p=Path('compiler/retire')
for m in ['v4','wake4']:
 for t in ['0','1','2','sys']:
  files=[p/(('sc-' if t=='sys' else '')+m+'-'+str(i)+'.log') for i in range(1,4)]
  if not all(f.exists() and 'RESULT=0' in f.read_text() for f in files):continue
  v=[]
  for f in files:
   row=next(l for l in f.read_text().splitlines() if l.startswith('SYSCALL' if t=='sys' else 'RETIRE '+t))
   v.append([int(x)/(50000 if t=='sys' else 1000) for x in row.split()[1 if t=='sys' else 2:]])
  a=sorted(sum(v,[]))
  print(m,t,len(a),*[a[math.ceil(len(a)*q)-1] for q in [.5,.9,1]],'boot medians',[round(st.median(x),2) for x in v])
