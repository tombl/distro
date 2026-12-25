W=${1:-/tmp/kbuild/arch/wasm/vmlinux.wat}
grep -E 'memory.init|data.drop' $W | sed -n '1p;835,842p'; grep -oE 'memory\.init \$[^ )]+' $W | sed -E 's/memory.init \$//; s/^(\.[a-z_]+(\.\.[a-z]+)?).*/\1/' | uniq -c | head -40
