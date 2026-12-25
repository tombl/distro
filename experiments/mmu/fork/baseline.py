"""Narrow post-link experiment derived from lab/fork/postlink.mjs.

Accepted input: named, directly called i32-only functions with a scalar
result, no internal control flow. Ordinary libc callees are left as-is.
"""
from pathlib import Path
import re
import sys

source = Path('raw.wat').read_text()
forms = re.split(r'\n  (?=\()', source[len('(module\n  '):].rstrip()[:-1])
def locals_in(text):
    return re.findall(r'\((?:param|local) (\$\S+) i32\)', text)
def ids(n):
    return [f'$spill{i}' for i in range(n)]
def emit(lines):
    return '\n    '.join(lines) + ')'

funcs = {f.split()[1]:f for f in forms if f.startswith('(func ')}
arity = {k:len(locals_in(s.splitlines()[0])) for k,s in funcs.items()}
arity['$lowland.fork'] = 0
targets = {'$lowland.fork'}
while True:
    callers = {k for k,s in funcs.items() if any(t in targets and t!='$run'
               for t in re.findall(r'\bcall (\$[\w.]+)', s))}
    if callers <= targets: break
    targets |= callers
assert '$run' in targets, targets
sites=[]
rewritten={}
cold=[]
for name,s in funcs.items():
    if name not in targets: continue
    head,*body = map(str.strip,s[:-1].splitlines())
    if not head.endswith('(result i32)') or re.search(r'\b(i64|f32|f64|v128|\w+ref)\b',s):
        raise ValueError(name)
    decl = body.pop(0) if body[0].startswith('(local ') else ''
    locals_ = locals_in(head+decl)
    after={}
    live=set()
    for i in reversed(range(len(body))):
        op,*args=body[i].split()
        if op=='local.get': live.add(args[0])
        if op in ('local.set','local.tee'): live.discard(args[0])
        if op=='call': after[i]=sorted(live)
    height=ntmp=0
    expands=[]
    local_sites=[]
    for i,ins in enumerate(body):
        op,*args=ins.split()
        if op in ('i32.const','local.get','global.get'): height+=1
        elif op in ('local.set','global.set','drop'): height-=1
        elif op in ('local.tee','i32.load','i32.eqz'): pass
        elif op in ('i32.add','i32.shl','i32.sub','i32.mul','i32.xor','i32.atomic.rmw.add','i32.and','i32.or'): height-=1
        elif op=='i32.store': height-=2
        elif op=='call':
            fn=args[0]
            if fn in funcs:
                assert funcs[fn].splitlines()[0].endswith('(result i32)')
            keep=height-arity[fn]
            assert keep>=0
            if fn in targets:
                pc=len(sites)
                ntmp=max(ntmp,height)
                temps=ids(height)
                prefix=temps[:keep]
                fields=prefix+after[i]
                assert len(fields)<=16
                sites.append((name,pc,fields))
                local_sites.append((pc,i,prefix,after[i]))
                # The stack prefix remains beneath the block. A private tag
                # alone reaches this catch, which has no effect on normal EH.
                lines=[*('local.set '+x for x in reversed(temps)),
                       *('local.get '+x for x in prefix),
                       'block $ok (result i32)',
                       'block $caught (result exnref)',
                       'try_table (result i32) (catch_ref $capture $caught)',
                       *('local.get '+x for x in temps[keep:]),
                       ins if fn!='$lowland.fork' else 'throw $capture',
                       'end','br $ok','end',
                       'call $push','local.tee $frame',f'i32.const {pc}','i32.store']
                for j,x in enumerate(fields):
                    lines += ['local.get $frame','local.get '+x,f'i32.store offset={4+4*j}']
                ins='\n    '.join(lines+['throw_ref','end'])
            height=keep+1
        else: raise ValueError((name,ins))
        assert height>=0
        expands.append(ins)
    assert height==1
    tmp=' '.join(f'(local {n} i32)' for n in [*ids(ntmp),'$frame'])
    rewritten[name]=emit([head,decl,tmp,*expands])
    for pc,i,prefix,live in local_sites:
        lines=[f'(func $resume{pc} (param $ret i32) (param $src i32) (result i32)',
               *[f'(local {x} i32)' for x in locals_],tmp]
        for j,x in enumerate(prefix+live):
            lines+=['local.get $src', f'i32.load offset={4+4*j}']
            if j>=len(prefix): lines+=['local.set '+x]
        cold.append(emit(lines+['local.get $ret',*expands[i+1:]]))

# The call at the C entry boundary has no live suffix except return to libc.
# Parent returns normally after dispatch. Child returns its main result to exit.
rewritten['$child_restore']='''(func $child_restore (param $src i32)
    local.get $src i32.load global.set $__stack_pointer
    local.get $src i32.load offset=4 global.set $__tls_base
    i32.const 0 call $dispatch call $child_done unreachable)'''
runtime='''
  (tag $capture)
  (func $fork_now (result i32)
    call $record global.get $__stack_pointer i32.store
    call $record global.get $__tls_base i32.store offset=4
    call $spawn)
  (func $bridge (param $arg i32) (result i32)
    block $split
      try_table (result i32) (catch $capture $split)
        local.get $arg call $run
      end
      return
    end
    call $fork_now call $dispatch)
  (func $dispatch (param $ret i32) (result i32) (local $src i32)
    loop $again
      call $pop local.tee $src i32.eqz if local.get $ret return end
      block $split
        try_table (catch $capture $split)
          CALLS
          unreachable
        end
        unreachable
      end
      call $fork_now local.set $ret
      br $again
    end
    unreachable)
'''
calls=[]
for _,pc,_ in sites:
    calls.append(f'''local.get $src i32.load i32.const {pc} i32.eq if
             local.get $ret local.get $src call $resume{pc} local.set $ret
             br $again
          end''')
runtime=runtime.replace('CALLS','\n          '.join(calls))
out=[]
for form in forms:
    if form.startswith('(import "lowland" "fork"'): continue
    if form.startswith('(func '):
        name=form.split()[1]
        form=rewritten.get(name,form.replace('call $run\n','call $bridge\n'))
    out.append(form)
Path('guest.wat').write_text('(module\n  '+'\n  '.join(out+cold+[runtime])+'\n)\n')
print('Captured sites and live fields:',sites)
