#!/usr/bin/env bash
# Makes ROOT/base-usr, the sandbox's /usr: the build machine's tools in bin and
# share, and our SDK's sysroot in include and lib, as in a recipe's build machine.
# usage: base.sh ROOT SDK TOOLS
set -euo pipefail
root=$1 sdk=$(readlink -f "$2") tools=$(readlink -f "$3") triple=wasm32-unknown-linux-musl
usr=$root/base-usr
sysroot=$(sed -n 's/^--sysroot=//p' "$(sed -n 's/.*--config=\([^ ]*\).*/\1/p' "$sdk/bin/$triple-cc")")
llvm=$(sed -n 's/^exec \([^ ]*\)\/bin\/clang .*/\1/p' "$sdk/bin/$triple-cc")
mkdir -p "$usr/bin" "$usr/lib/pkgconfig" "$usr/share/survey" "$root/etc"
cp -r --no-preserve=mode "$sysroot/include" "$usr/"
cp -r --no-preserve=mode "$sysroot/lib/." "$usr/lib/"
# Directories are real, so that dependencies can add to them.
(cd "$tools/share" && find -L . -maxdepth 6 \( -path ./doc -o -path ./man -o -path ./locale -o -path ./info \) -prune -o -type d -print0 | (cd "$usr/share" && xargs -0 mkdir -p)
 find -L . -maxdepth 6 \( -path ./doc -o -path ./man -o -path ./locale -o -path ./info -o -path './pkgconfig' \) -prune -o -type f -print0 | while IFS= read -r -d '' f; do ln -s "$(readlink -f "$f")" "$usr/share/$f"; done)
for f in "$tools"/bin/*; do ln -s "$(readlink -f "$f")" "$usr/bin/${f##*/}"; done
cat > "$usr/share/survey/$triple.cfg" <<EOF
--target=$triple
--sysroot=/usr
EOF
drv() { rm -f "$usr/bin/$1"; printf '#!%s\nexec %s/bin/%s --config=/usr/share/survey/%s.cfg "$@"\n' "$dash" "$llvm" "$2" $triple > "$usr/bin/$1"; chmod +x "$usr/bin/$1"; }
dash=$(ls -d /nix/store/*-dash-0.5.1*/bin/dash | head -1); ln -sf "$dash" "$usr/bin/sh" # Alpine has ash, and it starts faster
for n in cc clang $triple-cc $triple-clang $triple-gcc; do drv $n clang; done
for n in c++ clang++ $triple-c++ $triple-clang++ $triple-g++; do drv $n clang++; done
for n in cpp $triple-cpp; do drv $n "clang --driver-mode=cpp"; done
for t in ar ranlib nm strip objcopy objdump readelf size strings addr2line; do
  ln -sf "$llvm/bin/llvm-$t" "$usr/bin/$triple-$t"; ln -sf "$llvm/bin/llvm-$t" "$usr/bin/$t"
done
ln -sf "$llvm/bin/llvm-cxxfilt" "$usr/bin/$triple-c++filt"; ln -sf "$llvm/bin/ld" "$usr/bin/$triple-ld"; ln -sf "$llvm/bin/ld" "$usr/bin/ld"; ln -sf "$llvm/bin/wasm-ld" "$usr/bin/wasm-ld"
rm -f "$usr/bin/pkg-config" "$usr/bin/pkgconf"
# Everything links statically, so a library's private dependencies are needed too.
printf '#!%s\nexport PKG_CONFIG_LIBDIR=/usr/lib/pkgconfig:/usr/share/pkgconfig PKG_CONFIG_SYSTEM_INCLUDE_PATH=/usr/include PKG_CONFIG_SYSTEM_LIBRARY_PATH=/usr/lib\nexec %s --static "$@"\n' "$(readlink -f "$tools/bin/bash")" "$(readlink -f "$tools/bin/pkgconf")" > "$usr/bin/$triple-pkg-config"
chmod +x "$usr/bin/$triple-pkg-config"; ln -s $triple-pkg-config "$usr/bin/pkg-config"; ln -s $triple-pkg-config "$usr/bin/pkgconf"
sed "s,^enable_shared=.*,,; s, /nix/store/[^ ]*-config.site, /usr/share/lowland-config.site," "$sdk/share/config.site" > "$usr/share/config.site"
cp --no-preserve=mode "$(sed -n 's/^ *\. //p' "$sdk/share/config.site")" "$usr/share/lowland-config.site"
sed "s,$sdk,/usr,g; s,$sysroot,/usr,; /FIND_ROOT_PATH_MODE/d" "$sdk/share/cmake/$triple.cmake" > "$usr/share/lowland.cmake"
sed -i '/CMAKE_SYSROOT/d' "$usr/share/lowland.cmake"
mkdir -p "$usr/share/meson/cross"
sed "s,$sdk,/usr,g; s/^b_staticpic = false/&\nprefer_static = true/" "$sdk/share/meson/cross/$triple" > "$usr/share/meson/cross/$triple"
# Every meson setup is a cross build.
meson=$(readlink "$usr/bin/meson"); rm "$usr/bin/meson"
cat > "$usr/bin/meson" <<EOF
#!$(readlink -f "$tools/bin/bash")
case \$1 in
  compile|install|test|introspect|configure|rewrite|wrap|subprojects|dist|init|env2mfile|devenv|format|--version|--help|--internal) exec $meson "\$@" ;;
  setup) shift ;;
esac
exec $meson setup --cross-file $triple "\$@"
EOF
chmod +x "$usr/bin/meson"
am=$(find -L "$tools"/share/automake-* -maxdepth 1 -name config.sub | head -1); cp --no-preserve=mode "$am" "$usr/share/survey/"; cp --no-preserve=mode "${am%sub}guess" "$usr/share/survey/"
for s in config.sub config.guess; do chmod +x "$usr/share/survey/$s"; done
echo "root:x:0:0:root:/root:/bin/sh
tom:x:$(id -u):$(id -g)::/work/home:/bin/sh" > "$root/etc/passwd"
echo "root:x:0:
users:x:$(id -g):" > "$root/etc/group"
# Answers that earlier packages found: run.py's harvest().
echo "test ! -r /cache.site || . /cache.site" >> "$usr/share/config.site"
# Alpine's cmake package has these.
for t in cmake ctest; do printf '#!%s\nexport CMAKE_POLICY_VERSION_MINIMUM=3.5\nexec %s "$@"\n' "$dash" $t > "$usr/bin/${t}3.5"; chmod +x "$usr/bin/${t}3.5"; done
# Meson asks pkg-config for this one, and it runs on the build machine.
printf 'pkgdatadir=/usr/share/wayland\nwayland_scanner=/usr/bin/wayland-scanner\nName: Wayland Scanner\nDescription: Wayland scanner\nVersion: 1.24.0\n' > "$usr/lib/pkgconfig/wayland-scanner.pc"
