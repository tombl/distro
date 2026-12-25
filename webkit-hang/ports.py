# gdb -p <pid> -batch -nx -x ports.py : the lock and the two ports of a message port deadlock
import gdb
gdb.execute('set pagination off'); m=gdb.selected_inferior()
base=int(next(l for l in gdb.execute('info sharedlibrary',to_string=True).split('\n') if 'libWPEWebKit' in l).split()[0],16)
q=lambda a:int.from_bytes(bytes(m.read_memory(a,8)),'little')
print('lock byte',bytes(m.read_memory(base+0x840b0ad,1)))
for t in m.threads():
    t.switch(); f=gdb.newest_frame(); ports=[]; locks=[]
    while f:
        o=f.pc()-base
        if o==0x14a3b9e: ports.append(int(f.read_register('rbx'))&(2**64-1))
        if o==0x24ec9d9: locks.append(hex((int(f.read_register('rbx'))&(2**64-1))-base))
        try: f=f.older()
        except gdb.error: break
    if len(ports)>1: print('LWP',t.ptid[1],'waits for lock at',locks,'ports',[(hex(p),'id %d-%#x'%(q(p+0x48),q(p+0x50))) for p in ports])
