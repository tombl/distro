# A dbus-daemon for the tests only. It can't activate services, which needs fork().
set -e
export PATH=$HOME/.local/bin:/tmp/sdk/bin:$PATH PKG_CONFIG_LIBDIR=/tmp/sys/lib/pkgconfig H=wasm32-unknown-linux-musl
cd /tmp/x/expat-2.7.1; CC=$H-cc AR=$H-ar RANLIB=$H-ranlib CFLAGS=-O2 ./configure --host=$H --prefix=/tmp/sys --disable-shared --without-tests --without-examples --without-docbook --without-xmlwf; make -j2 install
cat > /tmp/dbus.ini <<E
[built-in options]
c_args = ['-Dfork()=(-1)', '-Wno-implicit-function-declaration']
E
cd /tmp/x/dbus-1.16.2; rm -rf /tmp/dw; meson setup /tmp/dw --cross-file /tmp/sdk/share/meson/cross/$H --cross-file /tmp/dbus.ini --prefix=/usr --localstatedir=/var --sysconfdir=/etc --buildtype=release \
 -Dmodular_tests=disabled -Dintrusive_tests=false -Dinstalled_tests=false -Dxml_docs=disabled -Ddoxygen_docs=disabled -Dducktype_docs=disabled -Dqt_help=disabled -Dselinux=disabled -Dapparmor=disabled -Dlibaudit=disabled -Dsystemd=disabled -Dx11_autolaunch=disabled -Drelocation=disabled -Dmessage_bus=true
ninja -C /tmp/dw; DESTDIR=/tmp/gi meson install -C /tmp/dw --no-rebuild
