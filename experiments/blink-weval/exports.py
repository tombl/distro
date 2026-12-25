# exports.py IN OUT: adds the exports that weval looks for, by the names of functions
import sys
b = open(sys.argv[1], 'rb').read()
want = {'__weval_pending_head': 'weval.pending.head', '__weval_is_wevaled': 'weval.is.wevaled', '__weval_func_1': 'weval.func.1'}
def leb(p):
    r = s = 0
    while True:
        c = b[p]; p += 1; r |= (c & 127) << s; s += 7
        if c < 128: return r, p
def enc(n):
    o = b''
    while True:
        c = n & 127; n >>= 7
        if not n: return o + bytes([c])
        o += bytes([c | 128])
secs = []; p = 8
while p < len(b):
    i = b[p]; n, q = leb(p + 1); secs.append((i, b[p:q + n], q, q + n)); p = q + n
assert not any(s[0] == 7 for s in secs)
found = {}
for i, _, q, e in secs:
    if i: continue
    n, r = leb(q)
    if b[r:r + n] != b'name': continue
    r += n
    while r < e:
        k = b[r]; n, r2 = leb(r + 1); end = r2 + n
        if k == 1:
            c, r2 = leb(r2)
            for _ in range(c):
                f, r2 = leb(r2); l, r2 = leb(r2); name = b[r2:r2 + l].decode(); r2 += l
                if name in want: found[want[name]] = f
        r = end
assert len(found) == len(want), found
body = enc(len(found)) + b''.join(enc(len(k)) + k.encode() + b'\0' + enc(v) for k, v in found.items())
out = b[:8]; done = False
for i, raw, _, _ in secs:
    if not done and i in (8, 9, 10, 11, 12): out += b'\x07' + enc(len(body)) + body; done = True
    out += raw
open(sys.argv[2], 'wb').write(out)
