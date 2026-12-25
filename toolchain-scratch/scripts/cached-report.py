import json,re
r=json.load(open('/tmp/cached.json')); n=lambda p:p.split('/')[3][33:]
key=re.compile(r'^(llvm-toolchain-unwrapped|llvm-runtimes|llvm-toolchain|musl$|sysroot|wasm32-unknown-linux-musl-llvm|stdenv-linux|linux-0|clang-static|rustc-wasm-linux|rustc-unsysrooted|rustc$|rust-std-wasm|rust-sysroot|wasm-sdk)')
for d,o,p,h,x in sorted(r,key=lambda t:n(t[2])):
    if key.match(n(p)): print('YES' if h else 'no ',n(p),p.split('/')[3][:8])
pk=[(n(p),h) for d,o,p,h,x in r if '-static-wasm32' in p and not n(p).startswith(('basic-init','apk','vm-test'))]
print('packages',sum(h for _,h in pk),'of',len(pk),'missing:',sorted(a.replace('-static-wasm32-unknown-linux-musl','') for a,h in pk if not h))
roots={l.strip().split('/')[-1] for l in open('/tmp/588-drvs2') if l.strip()}
ck=[(n(p),h) for d,o,p,h,x in r if d.split('/')[-1] in roots and o=='out']
print('checks',sum(h for _,h in ck),'of',len(ck)); print('present:',[a for a,h in ck if h])
