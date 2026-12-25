# dmp.py FILE: Crashpad's annotations in a minidump (simple string objects)
import struct,sys
d=open(sys.argv[1],'rb').read()
n,rva=struct.unpack_from('<II',d,8)
def s8(r):
    if not r: return ''
    l,=struct.unpack_from('<I',d,r); return d[r+4:r+4+l].decode('utf8','replace')
for i in range(n):
    t,sz,r=struct.unpack_from('<III',d,rva+12*i)
    if t==0x43500001:
        v=struct.unpack_from('<I',d,r)[0]
        # version, report guid, client guid, simple annotations, module list
        msz,mr=struct.unpack_from('<II',d,r+4+16+16+8)
        c,=struct.unpack_from('<I',d,mr)
        for m in range(c):
            idx,ls,lr=struct.unpack_from('<III',d,mr+4+12*m)
            osz,orv=struct.unpack_from('<II',d,lr+4+16)
            if not orv: continue
            k,=struct.unpack_from('<I',d,orv)
            for a in range(k):
                nm,ty,res,val=struct.unpack_from('<IHHI',d,orv+4+12*a)
                name=s8(nm)
                if 'v8' in name or 'oom' in name: print(name,'=',s8(val))
