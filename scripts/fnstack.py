# usage: fnstack.py <function>... < module.wat   prints each function's uses of __stack_pointer and its direct calls
import re,sys
cur=None;out={}
for line in sys.stdin:
    m=re.match(r'\s*\(func (\$\S+)',line)
    if m: cur=m.group(1); continue
    if cur in sys.argv[1:]:
        d=out.setdefault(cur,[])
        if '__stack_pointer' in line or re.search(r'\bcall ',line): d.append(line.strip())
for f in sys.argv[1:]: print(f, out.get(f,'(not found: inlined?)'))
