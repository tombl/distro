"""Narrow post-link experiment derived from lab/fork/postlink.mjs.

Accepted input: named i32-only functions with direct calls or a specifically
identified indirect call, a scalar
result, no internal control flow. Ordinary libc callees are left as-is.
"""
from pathlib import Path
import re
import sys

source = Path('raw.wat').read_text()
source = re.sub(r"^\(module \$[^\n]+", "(module", source)
symbol = re.search(r'\(import "lowland" "fork" \(func (\$[^ ]+)', source).group(1)
source = source.replace('call '+symbol+'\n', 'call $lowland.fork\n')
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
# The benchmark's sole indirect site selects leaf or middle via a volatile
# function pointer. Other call_indirect sites in libc are outside this root.
benchmark = '$measure' in funcs
mode = sys.argv[1]
assert mode in ('capture','direct')
if mode=='direct':
    assert benchmark
    source=source.replace(next(f for f in forms if f.startswith('(import "lowland"')), '')
    source=source.replace('call $lowland.fork','call $probe')
    Path('guest.wat').write_text(source.rstrip()[:-1]+'''
    (func $probe (result i32)
        call $measure if call $direct return end i32.const 1))''')
    sys.exit(0)
root='$main' if '$main' in funcs and '$fork' in funcs else '$run'
targets = {'$lowland.fork'}
if benchmark:
    targets.add('$middle')
    arity['$indirect']=2 # one i32 argument plus table index
    targets.add('$indirect')
while True:
    callers = {k for k,s in funcs.items() if any(t in targets and t!=root
               for t in re.findall(r'\bcall (\$[\w.]+)', s))}
    if callers <= targets: break
    targets |= callers
assert root in targets, targets
sites=[]
rewritten={}
cold=[]
resumes=[]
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
        if op in ('call','call_indirect'): after[i]=sorted(live)
    height=ntmp=0
    expands=[]
    local_sites=[]
    for i,ins in enumerate(body):
        op,*args=ins.split()
        if op in ('i32.const','local.get','global.get'): height+=1
        elif op in ('local.set','global.set','drop'): height-=1
        elif op in ('local.tee','i32.load','i32.eqz'): pass
        elif op in ('i32.add','i32.ne','i32.shl','i32.sub','i32.mul','i32.xor','i32.atomic.rmw.add','i32.and','i32.or'): height-=1
        elif op=='i32.store': height-=2
        elif op in ('call','call_indirect'):
            fn=args[0]
            if op=='call_indirect':
                assert benchmark and name=='$middle' and args[0]=='$__indirect_function_table'
                typ=re.search(r'\(type (\$\w+)\)',ins).group(1)
                assert f'(type {typ} (func (param i32) (result i32)))' in forms
                fn='$indirect'
            nresults=1
            if fn in funcs:
                signature=funcs[fn].splitlines()[0]
                if '(result ' in signature:
                    assert signature.endswith('(result i32)')
                else:
                    assert fn not in targets
                    nresults=0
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
                       ins if fn!='$lowland.fork' else ('call $probe' if benchmark else 'throw $capture'),
                       'end','br $ok','end',
                       'call $push','local.tee $frame',f'i32.const {pc}','i32.store']
                for j,x in enumerate(fields):
                    lines += ['local.get $frame','local.get '+x,f'i32.store offset={4+4*j}']
                ins='\n    '.join(lines+['throw_ref','end'])
            height=keep+nresults
        else: raise ValueError((name,ins))
        assert height>=0
        expands.append(ins)
    assert height==1
    tmp=' '.join(f'(local {n} i32)' for n in [*ids(ntmp),'$frame'])
    rewritten[name]=emit([head,decl,tmp,*expands])
    # Cold reentry jumps into one shared suffix per function. Each nested
    # block's result stack is exactly the live prefix plus its call result.
    # Falling through to a later site uses the very same protected call.
    assert local_sites
    target='$resume.'+name[1:]
    resumes.extend([target] * len(local_sites))
    lines=[f'(func {target} (param $ret i32) (param $src i32) (result i32)',
           *[f'(local {x} i32)' for x in locals_],tmp]
    for pc,i,prefix,live in reversed(local_sites):
        results=' '.join(['i32']*(1+len(prefix)))
        lines.append(f'block $site{pc} (result {results})')
    for pc,i,prefix,live in local_sites:
        lines+=['local.get $src','i32.load',f'i32.const {pc}','i32.eq','if']
        for j,x in enumerate(prefix+live):
            lines+=['local.get $src', f'i32.load offset={4+4*j}']
            if j>=len(prefix): lines+=['local.set '+x]
        lines+=['local.get $ret',f'br $site{pc}','end']
    lines+=['unreachable']
    last=local_sites[0][1]
    for pc,i,prefix,live in local_sites:
        if i>last: lines+=expands[last+1:i+1]
        lines+=['end']
        last=i
    lines+=expands[last+1:]
    cold.append(emit(lines))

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
          local.get $ret local.get $src local.get $src i32.load
          call_indirect $suffix (param i32 i32) (result i32)
          local.set $ret
          br $again
        end
        unreachable
      end
      call $fork_now local.set $ret
      br $again
    end
    unreachable)
'''
runtime+=f"""
  (table $suffix {len(resumes)} funcref)
  (elem (table $suffix) (i32.const 0) func {" ".join(resumes)})
"""
if benchmark:
    runtime+="""
    (func $probe (result i32)
        call $measure if throw $capture end i32.const 1)
    """
if root=='$main':
    assert arity[root]==2
    runtime=runtime.replace('bridge (param $arg i32)', 'bridge (param $arg i32) (param $argv i32)')
    runtime=runtime.replace('local.get $arg call $run','local.get $arg local.get $argv call $main')
out=[]
for form in forms:
    if form.startswith('(import "lowland" "fork"'): continue
    if form.startswith('(func '):
        name=form.split()[1]
        form=rewritten.get(name,re.sub(r'call '+re.escape(root)+r'(?=[\s)])','call $bridge',form))
    out.append(form)
Path('guest.wat').write_text('(module\n  '+'\n  '.join(out+cold+[runtime])+'\n)\n')
print('Captured sites and live fields:',sites)
