import re,sys
def sub(p, fn):
    s=open(p).read(); n=re.sub(r'<<<<<<< HEAD\n(.*?)=======\n(.*?)>>>>>>> [^\n]*\n', fn, s, flags=re.S); assert n!=s,p; open(p,'w').write(n)
def lines(m): return ''.join(sorted((m[1]+m[2]).splitlines(True)))
sub('distro/by-name/basic-init/package.nix', lines)
sub('packages/browser-tests/package.nix', lines)
sub('packages/browser-tests/server.js', lines)
sub('packages/browser-tests/app.js', lambda m: m[1]+'\n'+m[2])
sub('packages/lowland/src/machine/worker.ts', lambda m: m[2]+m[1].splitlines(True)[1])
