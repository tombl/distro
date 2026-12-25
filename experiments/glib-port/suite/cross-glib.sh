# Cross-compiles GLib and its tests into /tmp/gw, for quick iteration only.
set -e
export PATH=$HOME/.local/bin:/tmp/sdk/bin:$PATH PKG_CONFIG_LIBDIR=/tmp/sys/lib/pkgconfig
cd /tmp/src/glib-2.90.3
cat > /tmp/cross.ini <<E
[built-in options]
c_args = ['-mgc']
c_link_args = ['-Wl,--strip-debug']
E
[ -f /tmp/gw/build.ninja ] || meson setup /tmp/gw --cross-file /tmp/sdk/share/meson/cross/wasm32-unknown-linux-musl --cross-file /tmp/cross.ini \
  --prefix=/usr --buildtype=release -Ddebug=false -Dtests=true -Dinstalled_tests=true -Dselinux=disabled -Dlibmount=disabled -Dxattr=false \
  -Dman-pages=disabled -Dintrospection=disabled -Dnls=disabled -Dsysprof=disabled
nice ninja -C /tmp/gw -k0 "$@"
