# Cross-compiles irssi into /tmp/ii, from /tmp/x/irssi-1.4.5 after irssi-patch.py.
set -e
export PATH=$HOME/.local/bin:/tmp/sdk/bin:$PATH PKG_CONFIG_LIBDIR=/tmp/sys/lib/pkgconfig H=wasm32-unknown-linux-musl
cd /tmp/x/irssi-1.4.5
[ -d /tmp/iw ] || meson setup /tmp/iw --cross-file /tmp/sdk/share/meson/cross/$H --prefix=/usr --sysconfdir=/etc --buildtype=release -Ddefault_library=static -Dwith-perl=no -Dwith-otr=no -Ddisable-utf8proc=yes -Denable-true-color=yes "-Dc_args=-mgc -I/tmp/sys/include" -Dc_link_args=-L/tmp/sys/lib
ninja -C /tmp/iw; DESTDIR=/tmp/ii meson install -C /tmp/iw --no-rebuild
