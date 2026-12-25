# Makes the annotated copies of Blink's integer core. Each rule is a change Blink itself would need.
import os,re,sys
B=sys.argv[1]+'/blink/'
O=sys.argv[2]+'/'
total=0
def conv(name):
    global total
    s=o=open(B+name).read()
    if name=='alu.c':
        s=s.replace('''  m->flags &= ~(CF | ZF | SF | OF | AF | 0xFF000000u);
  m->flags |= sf << FLAGS_SF | cf << FLAGS_CF | !x << FLAGS_ZF |
              of << FLAGS_OF | af << FLAGS_AF | (x & 0xFF) << 24;''','''  SetFlags(m, (OtherFlags(m) & ~(CF | ZF | SF | OF | AF | 0xFF000000u)) |
                  sf << FLAGS_SF | cf << FLAGS_CF | !x << FLAGS_ZF |
                  of << FLAGS_OF | af << FLAGS_AF | (x & 0xFF) << 24);''')
        s=re.sub(r'const aluop_f k(Alu|Bsu)\[.*?\n};\n','',s,flags=re.S)
        s=s.replace('''  m->flags &= ~(CF | OF);
  m->flags |= cf << FLAGS_CF | of << FLAGS_OF;''','''  SetFlags(m, (GetFlags(m) & ~(CF | OF)) | cf << FLAGS_CF | of << FLAGS_OF);''')
    s=re.sub(r'm->flags \^= (.*?);',r'SetFlags(m, GetFlags(m) ^ \1);',s)
    s=re.sub(r'm->flags = (.*?);',r'SetFlags(m, \1);',s)
    s=s.replace('m->flags','GetFlags(m)')
    s=re.sub(r'm->ip \+= (.*?);',r'SetVip(m, GetVip(m) + \1);',s)
    s=re.sub(r'm->ip = (.*?);',r'SetVip(m, \1);',s)
    s=s.replace('m->ip','GetVip(m)')
    s=s.replace('m->cl','Get8(m->cx)').replace('m->ds.base','SegBase(m, ds)').replace('m->ss.base','SegBase(m, ss)')
    # operation tables become switches
    s=re.sub(r'kAlu\[([^\]]+)\]\[([^\]]+)\]\(\s*m,',r'AluCall((\1) << 2 | (\2), m,',s)
    s=re.sub(r'kAlu\[([^\]]+)\]\[([^\]]+)\]',r'((\1) << 2 | (\2))',s)
    s=re.sub(r'kBsu\[(ModrmReg\(rde\))\]\[([^\]]+)\]',r'(64 | (\1) << 2 | (\2))',s)
    s=re.sub(r'kAlu\[([^\]]+)\]',r'((\1) << 2)',s)
    s=re.sub(r'kAluFast\[([^\]]+)\](\[[^\]]+\])?','0',s)
    s=re.sub(r'const aluop_f (\w+)\[4\]',r'int \1',s)
    s=re.sub(r'\baluop_f (op|f)\b',r'int \1',s).replace('static aluop_f Bsubi','static int Bsubi')
    s=re.sub(r'\bops\[(RegLog2\(rde\)|WordLog2\(rde\))\]\(m,',r'AluCall(ops | \1, m,',s)
    s=re.sub(r'\b(f?ops|fast)\[(RegLog2\(rde\)|WordLog2\(rde\))\]',r'(\1 | \2)',s)
    if name in('machine.c','alui.c','alu1.c','alu2.c'): s=re.sub(r'(?<![\w>])(op|f)\(m, ',r'AluCall(\1, m, ',s)
    s=re.sub(r'\bcc_f\b','int',s).replace('kConditionCode[code]','code').replace('cc(m)','CcCall(cc, m)')
    s=s.replace('kStackOsz[Osz(rde)][Mode(rde)]','(Osz(rde) ? 2 : 8)').replace('kCallOsz[Osz(rde)][Mode(rde)]','8')
    # a locked operation reads its register operand directly
    s=re.sub(r'atomic_load_explicit\(\(_Atomic\(u(\d+)\) \*\)q, memory_order_relaxed\)',r'Get\1(q)',s)
    if name=='stack.c':
        s=s.replace('  u8 b[8];\n  void *p[2];','  static u8 b[8];\n  static void *p[2];')
        s=s.replace('PushN(A, ReadStackWord(RegRexbSrm(m, rde), osz)','PushN(A, osz == 8 ? Get64(RegRexbSrm(m, rde)) : Get16(RegRexbSrm(m, rde))')
    if name=='bus.c':
        for n,t in(('8','u8'),('16','u16'),('32','u32'),('64','u64')):
            s=s.replace(f'i64 Load{n}(const u8 p[{int(n)//8}]) {{',f'i64 Load{n}(const u8 p[{int(n)//8}]) {{\n  if (IsRegisterOperand()) return Get{n}(p);')
            s=s.replace(f'void Store{n}(u8 p[{int(n)//8}], u64 x) {{',f'void Store{n}(u8 p[{int(n)//8}], u64 x) {{\n  if (IsRegisterOperand()) {{\n    Put{n}(p, x);\n    return;\n  }}')
    if name=='machine.c':
        s=s[:s.index('static const nexgen32e_f kNexgen32e[')]
        s=re.sub(r'static const nexgen32e_f kOp0ff.*?\n}\n','',s,flags=re.S)
    s=re.sub(r'\((A, )(Not|Neg|Inc|Dec)8\)',lambda k:'(A, ALU_%s << 2)'%k[2].upper(),s); open(O+name,'w').write(s)
    import difflib
    d=[l for l in difflib.unified_diff(o.splitlines(),s.splitlines(),n=0) if l[:1] in'+-' and l[:3] not in('+++','---')]
    a=sum(l[0]=='+' for l in d); total+=a
    print(name,'+%d -%d'%(a,len(d)-a))
for f in 'flags.h flags.c alu.c alu1.c alu2.c alui.c modrm.c bus.c stack.c machine.c address.c'.split(): conv(f)
print('total lines changed',total)
