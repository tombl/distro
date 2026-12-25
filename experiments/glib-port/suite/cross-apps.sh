# Cross-compiles GLib's libraries into /tmp/sys, then json-glib and chafa, for quick iteration only.
set -e
export PATH=$HOME/.local/bin:/tmp/sdk/bin:$PATH PKG_CONFIG_LIBDIR=/tmp/sys/lib/pkgconfig H=wasm32-unknown-linux-musl
export CC=$H-cc CXX=$H-c++ AR=$H-ar RANLIB=$H-ranlib
cp -r /tmp/gi/usr/include /tmp/sys/; cp -r /tmp/gi/usr/lib/libg*.a /tmp/gi/usr/lib/glib-2.0 /tmp/sys/lib/; cp /tmp/gi/usr/lib/pkgconfig/g*.pc /tmp/sys/lib/pkgconfig/
sed -i 's,^prefix=.*,prefix=/tmp/sys,' /tmp/sys/lib/pkgconfig/g*-2.0.pc
sed -i 's,^\(glib_mkenums\|glib_genmarshal\|glib_compile_resources\|glib_compile_schemas\|gdbus_codegen\)=.*,\1=/usr/bin/\1,; s,/usr/bin/glib_mkenums,/usr/bin/glib-mkenums,; s,/usr/bin/glib_genmarshal,/usr/bin/glib-genmarshal,; s,/usr/bin/glib_compile_resources,/usr/bin/glib-compile-resources,' /tmp/sys/lib/pkgconfig/g*-2.0.pc
unset CC CXX AR RANLIB
cd /tmp/x/json-glib-1.10.8; [ -d /tmp/jw ] || meson setup /tmp/jw --cross-file /tmp/sdk/share/meson/cross/$H --prefix=/usr --buildtype=release -Dintrospection=disabled -Dman=false -Ddocumentation=disabled -Dnls=disabled -Dtests=true -Dinstalled_tests=true
ninja -C /tmp/jw; DESTDIR=/tmp/ji meson install -C /tmp/jw --no-rebuild
