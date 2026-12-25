"""Rewrite already-lowered IR into the proposed shape: put a longjmp catchswitch
in front of every cleanuppad whose parent is none. Text-only; expects -O0 input
(no phis in cleanup blocks, no SSA values live across setjmp)."""
import re, sys
def fix(fn):
    if '%functionInvocationId' not in fn: return fn, 0
    blocks = re.split(r'\n(?=[\w.$"-]+:)', fn)
    pads = [re.match(r'([\w.$-]+):', b).group(1) for b in blocks[1:]
            if re.match(r'[^\n]*\n\s*%\S+ = cleanuppad within none', b)]
    new = []
    for i, p in enumerate(pads):
        fn = re.sub(r'unwind label %' + re.escape(p) + r'(?![\w.$-])', f'unwind label %fx.disp{i}', fn)
        new.append(f'''
fx.disp{i}:
  %fx.cs{i} = catchswitch within none [label %fx.catch{i}] unwind label %{p}

fx.catch{i}:
  %fx.cp{i} = catchpad within %fx.cs{i} []
  %fx.t{i} = call ptr @llvm.wasm.catch(i32 1)
  %fx.vg{i} = getelementptr {{ ptr, i32 }}, ptr %fx.t{i}, i32 0, i32 1
  %fx.env{i} = load ptr, ptr %fx.t{i}, align 4
  %fx.val{i} = load i32, ptr %fx.vg{i}, align 4
  %fx.label{i} = call i32 @__wasm_setjmp_test(ptr %fx.env{i}, ptr %functionInvocationId) [ "funclet"(token %fx.cp{i}) ]
  %fx.c{i} = icmp eq i32 %fx.label{i}, 0
  br i1 %fx.c{i}, label %fx.re{i}, label %fx.end{i}

fx.re{i}:
  invoke void @__wasm_longjmp(ptr %fx.env{i}, i32 %fx.val{i}) [ "funclet"(token %fx.cp{i}) ]
          to label %fx.un{i} unwind label %{p}

fx.un{i}:
  unreachable

fx.end{i}:
  catchret from %fx.cp{i} to label %setjmp.dispatch
''')
    def phi(m):
        s = m.group(0)
        kind = 'label' if s.startswith('%label.phi') else 'val'
        assert kind == 'label' or re.match(r'%val\d* = phi', s), s
        for i in range(len(pads)): s += f', [ %fx.{kind}{i}, %fx.end{i} ]'
        return s
    head, rest = fn.split('setjmp.dispatch:', 1)
    d, tail = rest.split('switch i32', 1)
    if not re.search(r'%val\d* = phi', d):  # stock lowering saw no live longjmp here
        end = re.search(r'%label.phi = phi i32 \[ \S+, %(\S+) \]', d).group(1)
        d = d.replace('%label.phi', f'%val99 = phi i32 [ undef, %{end} ], [ undef, %entry ]\n  %label.phi', 1)
        tail = tail.replace('[ undef, %setjmp.dispatch ]', '[ %val99, %setjmp.dispatch ]')
    d = re.sub(r'%\S+ = phi .*', phi, d)
    fn = head + 'setjmp.dispatch:' + d + 'switch i32' + tail
    return fn.rstrip()[:-1] + ''.join(new) + '}\n', len(pads)
src = open(sys.argv[1]).read(); n = 0
def sub(m):
    global n; f, k = fix(m.group(0)); n += k; return f
out = re.sub(r'^define .*?^}\n', sub, src, flags=re.S | re.M)
open(sys.argv[2], 'w').write(out); print('interceptors:', n, file=sys.stderr)
