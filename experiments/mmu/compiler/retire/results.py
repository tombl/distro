from pathlib import Path
import math
for f in sorted(Path('compiler/retire').glob('*.log')):
 s=f.read_text()
 if 'RESULT=0' not in s:continue
 for l in s.splitlines():
  if l.startswith('RETIRE'):
   a=sorted(int(x)/1e3 for x in l.split()[2:])
   print(f.stem,l.split()[1],len(a),'us',*[a[math.ceil(len(a)*q)-1] for q in [.5,.9,1]])
