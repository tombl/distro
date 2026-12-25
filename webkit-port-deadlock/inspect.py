# gdb -p <pid> -batch -nx -x inspect.py : is this the port deadlock? Offsets are for Playwright's webkit-2370 only.
import gdb
base = min(int(l.split('-')[0],16) for l in open(f'/proc/{gdb.selected_inferior().pid}/maps') if 'libWPEWebKit-2.0.so' in l)
gdb.execute('set pagination off')
waiting, nested = [], []
for t in gdb.selected_inferior().threads():
    t.switch(); f, pcs, n = gdb.newest_frame(), [], 0
    try:
        while f and n < 45: pcs.append(f.pc()-base); f = f.older(); n += 1
    except gdb.error: pass
    if any(p in (0x4f1d5b0, 0x4f1d376) for p in pcs): waiting.append(t.ptid[1])
    if 0x4f1d5b0 in pcs and 0x4f1d59f in pcs: nested.append(t.ptid[1])
print('LOCK byte', hex(gdb.selected_inferior().read_memory(base+0x840b0ad,1)[0][0]), '| threads waiting for it', len(waiting), '| main waits', gdb.selected_inferior().pid in waiting, '| holding and asking again', nested)
