# gdb -p <pid> -batch -x frames.py : saved registers in every WebKit frame of the main thread and workers
import gdb
base=0x7fa705800000
gdb.execute('set pagination off')
for t in sorted(gdb.selected_inferior().threads(),key=lambda t:t.ptid[1]):
    if not ('Worker' in (t.name or '') or t.ptid[1]==t.ptid[0]) or 'Skia' in (t.name or ''): continue
    t.switch(); f=gdb.newest_frame(); print('== LWP',t.ptid[1],t.name); n=0
    while f and n<14:
        off=f.pc()-base
        if 0<off<0x8443000:
            print('  %#x'%off,' '.join('%s=%#x'%(r,int(f.read_register(r))&(2**64-1)) for r in ('rbx','rbp','r12','r13','r14','r15','rsp')))
        try: f=f.older()
        except gdb.error: break
        n+=1
