import re
c=open('lld/Common/ScriptLexer.cpp').read(); h=open('lld/include/lld/Common/ScriptLexer.h').read()
def r(s,a,b,n=1):
    assert s.count(a)>=1,a
    return s.replace(a,b)
c=r(c,'#include "ScriptLexer.h"\n#include "Config.h"\n','#include "lld/Common/ScriptLexer.h"\n#include "lld/Common/CommonLinkerContext.h"\n')
c=r(c,'using namespace lld::elf;\n','')
c=r(c,'Buffer::Buffer(Ctx &ctx, MemoryBufferRef mb)','Buffer::Buffer(MemoryBufferRef mb, StringRef sysroot)')
c=r(c,'ctx.arg.sysroot','sysroot')
c=r(c,'ScriptLexer::ScriptLexer(Ctx &ctx, MemoryBufferRef mb)\n    : ctx(ctx), curBuf(ctx, mb)','ScriptLexer::ScriptLexer(CommonLinkerContext &ctx, MemoryBufferRef mb,\n                         StringRef sysroot)\n    : ctx(ctx), curBuf(mb, sysroot)')
c=r(c,'errCount(ctx)','ctx.e.errorCount')
c=r(c,'ErrAlways(ctx) << s;','ctx.e.error(s);')
c=re.sub(r'ErrAlways\(ctx\) << curBuf.filename << ":" << \(lineno \+ 1\)\s*<< ": unclosed quote";','ctx.e.error(curBuf.filename + ":" + Twine(lineno + 1) +\n                    ": unclosed quote");',c)
h=r(h,'LLD_ELF_SCRIPT','LLD_COMMON_SCRIPT'); h=r(h,'namespace lld::elf {\nstruct Ctx;','namespace lld {\nclass CommonLinkerContext;'); h=r(h,'} // namespace lld::elf','} // namespace lld')
h=r(h,'    Buffer(Ctx &ctx, MemoryBufferRef mb);','    Buffer(MemoryBufferRef mb, StringRef sysroot);'); h=r(h,'  Ctx &ctx;','  CommonLinkerContext &ctx;')
h=r(h,'  explicit ScriptLexer(Ctx &ctx, MemoryBufferRef mb);','  ScriptLexer(CommonLinkerContext &ctx, MemoryBufferRef mb,\n              StringRef sysroot = {});')
open('lld/Common/ScriptLexer.cpp','w').write(c); open('lld/include/lld/Common/ScriptLexer.h','w').write(h)
p=open('lld/ELF/ScriptParser.cpp').read()
p=r(p,'#include "ScriptLexer.h"\n',''); p=r(p,'#include "Target.h"\n','#include "Target.h"\n#include "lld/Common/ScriptLexer.h"\n')
p=r(p,'  ScriptParser(Ctx &ctx, MemoryBufferRef mb) : ScriptLexer(ctx, mb), ctx(ctx) {}','  ScriptParser(Ctx &ctx, MemoryBufferRef mb)\n      : ScriptLexer(ctx, mb, ctx.arg.sysroot), ctx(ctx) {}'); p=r(p,'Buffer(ctx, *mb)','Buffer(*mb, ctx.arg.sysroot)')
open('lld/ELF/ScriptParser.cpp','w').write(p)
for f,a,b in [('lld/Common/CMakeLists.txt','  Reproduce.cpp\n','  Reproduce.cpp\n  ScriptLexer.cpp\n'),('lld/ELF/CMakeLists.txt','  ScriptLexer.cpp\n','')]:
    s=open(f).read(); open(f,'w').write(r(s,a,b))
