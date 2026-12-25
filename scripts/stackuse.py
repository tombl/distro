# usage: wasm-objdump/wasm2wat text on stdin -> which functions reachable from trigger_irq use __stack_pointer
import re,sys
funcs={};cur=None
for line in sys.stdin:
    m=re.match(r'\s*\(func (\$\S+)',line)
    if m: cur=m.group(1); funcs[cur]={'calls':set(),'sp':0,'ind':0,'n':0}
    elif cur is None: continue
    f=funcs[cur] if cur else None
    f['n']+=1
    for c in re.findall(r'\bcall (\$\S+?)\)?\s*$',line): f['calls'].add(c.rstrip(')'))
    if re.search(r'global\.(get|set) \$__stack_pointer',line): f['sp']+=1
    if 'call_indirect' in line: f['ind']+=1
for root in sys.argv[1:]:
    seen=[];todo=[root]
    while todo:
        x=todo.pop()
        if x in seen or x not in funcs: continue
        seen.append(x); todo+=funcs[x]['calls']
    print(root,'reaches',len(seen),[(x,'STACK' if funcs[x]['sp'] else '-', 'indirect' if funcs[x]['ind'] else '') for x in seen[:12]])
