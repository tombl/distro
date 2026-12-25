# Scratch: swaps the shared lexer in lld/wasm/LinkerScript.cpp for a private one, to count what that costs.
p='lld/wasm/LinkerScript.cpp'; s=open(p).read()
own='''
// Splits a script into tokens. The tokens differ between expressions, where
// `a-b` is three, and everything else, where it is a name.
class ScriptLexer {
protected:
  enum class State { Script, Expr };
  struct Token {
    StringRef str;
    explicit operator bool() const { return !str.empty(); }
    operator StringRef() const { return str; }
  };

  ScriptLexer(MemoryBufferRef mb)
      : filename(mb.getBufferIdentifier()), begin(mb.getBufferStart()),
        rest(mb.getBuffer()) {}

  std::string getCurrentLocation() {
    size_t line = 1 + StringRef(begin, prev.data() - begin).count('\\n');
    return (filename + ":" + Twine(line)).str();
  }
  // Errors cascade, so report only the first.
  void setError(const Twine &msg) {
    if (!errorCount())
      error(getCurrentLocation() + ": " + msg);
  }
  bool atEOF() { return errorCount() || (rest = skipSpace(rest)).empty(); }
  StringRef peek() {
    if (atEOF())
      return "";
    if (rest[0] == '"')
      return rest.substr(0, rest.find('"', 1) + 1);
    if (lexState == State::Expr && rest.starts_with("<<"))
      return rest.substr(0, 2);
    StringRef tok = rest.take_while([&](char c) {
      return isAlnum(c) || StringRef("_.$").contains(c) ||
             (lexState == State::Script &&
              StringRef("/\\\\~=+[]*?-!^:").contains(c));
    });
    return tok.empty() ? rest.substr(0, 1) : tok;
  }
  StringRef next() {
    StringRef tok = peek();
    if (!tok.empty()) {
      prev = tok;
      rest = rest.substr(tok.size());
    }
    return tok;
  }
  bool consume(StringRef tok) {
    if (peek() != tok)
      return false;
    next();
    return true;
  }
  void expect(StringRef tok) {
    if (atEOF())
      setError("unexpected EOF");
    else if (StringRef got = next(); got != tok)
      setError(tok + " expected, but got " + got);
  }
  Token till(StringRef tok) {
    if (atEOF())
      setError("unexpected EOF");
    StringRef str = next();
    return {str == tok ? "" : str};
  }

  State lexState = State::Script;

private:
  StringRef skipSpace(StringRef s) {
    while (true) {
      s = s.ltrim();
      if (s.starts_with("/*")) {
        size_t e = s.find("*/", 2);
        if (e == StringRef::npos)
          setError("unclosed comment in a linker script");
        s = e == StringRef::npos ? "" : s.substr(e + 2);
      } else if (s.starts_with("#")) {
        s = s.drop_until([](char c) { return c == '\\n'; });
      } else {
        return s;
      }
    }
  }

  StringRef filename;
  const char *begin;
  StringRef rest;
  StringRef prev = {begin, 0};
};

'''
s=s.replace('#include "lld/Common/ScriptLexer.h"\n','')
s=s.replace("using Expr = std::function<uint64_t()>;\n","using Expr = std::function<uint64_t()>;\n"+own.rstrip('\n')+"\n",1)
s=s.replace(": ScriptLexer(commonContext(), mb)",": ScriptLexer(mb)")
open(p,'w').write(s); print('own lexer lines:',own.strip().count('\n')+1,'code lines:',sum(1 for l in own.splitlines() if l.strip() and not l.strip().startswith('//')))
