#!/usr/bin/env bash
# Copies ROOT/base-usr to base-usr-fix, whose compiler takes fixes from $LW_FIX,
# and base-usr-stub, which also declares fork() and mmap(), with stubs that fail.
# usage: variants.sh ROOT
set -euo pipefail
root=$1; here=$(cd "$(dirname "$0")" && pwd); triple=wasm32-unknown-linux-musl
chmod -R u+w "$root"/base-usr-{fix,stub} 2>/dev/null || true; rm -rf "$root"/base-usr-{fix,stub}
cp -al "$root/base-usr" "$root/base-usr-fix"; u=$root/base-usr-fix
dash=$(readlink "$u/bin/sh"); clang=$(sed -n 's/^exec \([^ ]*\) .*/\1/p' "$u/bin/cc")
put() { rm -f "$u/bin/$1"; printf '#!%s\n%s\n' "$dash" "$2" > "$u/bin/$1"; chmod +x "$u/bin/$1"; }
for n in cc clang $triple-cc $triple-clang $triple-gcc; do put $n "exec $dash /survey/lwcc $clang \"\$@\""; done
for n in c++ clang++ $triple-c++ $triple-clang++ $triple-g++; do put $n "exec $dash /survey/lwcc $clang++ \"\$@\""; done
for p in gcc:cc g++:c++; do g=${p%:*}; real=$(readlink "$u/bin/$g"); ln -s "$real" "$u/bin/build-$g"
  put $g "case \" \$LW_FIX \" in *\" gccname \"*) exec ${p#*:} \"\$@\" ;; esac; exec $real \"\$@\""; done
meson=$(cat "$u/bin/meson"); rm "$u/bin/meson"
sed "s,^exec \(.*\) setup --cross-file \([^ ]*\) ,case \" \$LW_FIX \" in *\" shared \"*) set -- -Db_staticpic=true \"\$@\" ;; esac\n&," <<< "$meson" > "$u/bin/meson"; chmod +x "$u/bin/meson"
# CMake can't edit an RPATH in a WebAssembly file, and refuses to try.
echo 'set(CMAKE_SKIP_RPATH ON CACHE BOOL "")' > "$u/share/skip"; cat "$u/share/lowland.cmake" "$u/share/skip" > "$u/share/both"; mv -f "$u/share/both" "$u/share/lowland.cmake"; rm "$u/share/skip"
# CMake looks for these by LLVM's names beside the compiler, and stops projects that ask for LTO if it finds neither.
{ cat "$u/share/lowland.cmake"; for l in C CXX; do for t in ar ranlib; do echo "set(CMAKE_${l}_COMPILER_${t^^} /usr/bin/$triple-$t)"; done; done; } > "$u/share/lowland.cmake.new"
mv -f "$u/share/lowland.cmake.new" "$u/share/lowland.cmake"
# What configure would find out by running a program, which a cross build can't.
cat "$u/share/config.site" - > "$u/share/site.new" <<'EOF'
: ${xorg_cv_malloc0_returns_null=no} ${ac_cv_func_setpgrp_void=yes} ${gl_cv_func_strcasecmp_works=yes} ${ol_cv_pthread_select_yields=yes}
: ${ac_cv_func_malloc_0_nonnull=yes} ${ac_cv_func_realloc_0_nonnull=yes}
EOF
mv -f "$u/share/site.new" "$u/share/config.site"
cp -al "$root/base-usr-fix" "$root/base-usr-stub"; u=$root/base-usr-stub
for h in sys/mman.h unistd.h pty.h; do sed 's/#ifndef __wasm__/#if 1/' "$u/include/$h" > "$u/include/$h.new"; mv -f "$u/include/$h.new" "$u/include/$h"; done
t=$(mktemp -d); "$clang" --target=$triple --sysroot="$u" -O1 -c "$here/stub.c" -o "$t/survey_stub.o"
cp "$u/lib/libc.a" "$t/libc.a"; "$(readlink "$u/bin/ar")" rcs "$t/libc.a" "$t/survey_stub.o"; rm "$u/lib/libc.a"; cp "$t/libc.a" "$u/lib/libc.a"; rm -r "$t"
