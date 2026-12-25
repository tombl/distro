# usage: fnbody.py module.wat <function>...   stack pointer uses and calls inside each function's body only
import sys
want=set(sys.argv[2:]);cur=None;out={}
for line in open(sys.argv[1]):
    if line.startswith('  (func '):
        cur=line.split()[1]
        if cur in want: out[cur]=[]
        continue
    if line.startswith('  ('): cur=None
    if cur in want and ('__stack_pointer' in line or 'call' in line): out[cur].append(line.strip()[:90])
for k,v in out.items(): print(k,v)
print('missing',want-set(out))
