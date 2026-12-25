# Cross-compiles libffi's own call tests into /tmp/ft/t.
S=/tmp/src/ffi; cd $S/testsuite; rm -rf /tmp/ft; mkdir -p /tmp/ft/t
for d in libffi.call libffi.closures; do for f in $d/*.c; do n=$(basename $f .c)
 /tmp/sdk/bin/wasm32-unknown-linux-musl-cc -O0 -w -I$S/include -I/tmp/sys/include -I$S/wasm32-unknown-linux-musl -I$S/wasm32-unknown-linux-musl/include -Ilibffi.call -I. -o /tmp/ft/t/$d.$n $f /tmp/sys/lib/libffi.a -lm 2>/tmp/ft/$n.err || echo "NOBUILD $d.$n: $(grep error /tmp/ft/$n.err | head -1)"
done; done
ls /tmp/ft/t | wc -l
