cd /tmp/kbuild
LD=$(ls -d /nix/store/*llvm-toolchain-unwrapped*/bin/wasm-ld | head -1); W=$(ls -d /nix/store/*wabt*/bin/wasm2wat | head -1)
$LD --import-memory --max-memory=4294967296 --shared-memory --no-merge-data-segments --export-table --no-gc-sections -o /tmp/nogc.o --whole-archive vmlinux.a --no-whole-archive
$W /tmp/nogc.o --enable-all -o /tmp/nogc.wat; perl arch/wasm/scripts/sections.pl </tmp/nogc.wat >/tmp/logs/sec-nogc.json
python3 - <<'P'
import json
a=json.load(open('/tmp/logs/sec-gc.json'));b=json.load(open('/tmp/logs/sec-nogc.json'))
print('sections',len(a),len(b),'differ:',{k:(a.get(k,[0,0])[1],b.get(k,[0,0])[1]) for k in {*a,*b} if a.get(k,[0,0])[1]!=b.get(k,[0,0])[1]})
P
ls -l vmlinux.o /tmp/nogc.o
