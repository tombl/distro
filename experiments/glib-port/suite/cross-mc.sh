set -e
export PATH=/tmp/sdk/bin:$PATH PKG_CONFIG_LIBDIR=/tmp/sys/lib/pkgconfig H=wasm32-unknown-linux-musl
cd /tmp/x/mc-4.8.33
[ -f Makefile ] || CONFIG_SITE=/tmp/sdk/share/config.site ./configure --host=$H --prefix=/usr --sysconfdir=/etc --with-screen=ncurses --with-ncurses-includes=/tmp/sys/include --with-ncurses-libs=/tmp/sys/lib --without-x --without-gpm-mouse --disable-nls --disable-vfs-shell --disable-tests --disable-doxygen-doc --enable-background=no CC=$H-cc AR=$H-ar RANLIB=$H-ranlib PKG_CONFIG="pkg-config --static" CFLAGS=-O2 ac_cv_func_fork=no ac_cv_search_stdscr="none required"
make -j2; make DESTDIR=/tmp/mi install
