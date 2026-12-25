# With our compiler in place of the gcc its Makefile names.
prepare() { :; }
build() { make -f Makefile CC="$CC" AR="$AR" RANLIB="$RANLIB" libbz2.a; }
package() { install -Dm644 libbz2.a "$pkgdir/usr/lib/libbz2.a"; install -Dm644 bzlib.h "$pkgdir/usr/include/bzlib.h"; mkdir -p "$pkgdir/usr/lib/pkgconfig"; printf 'Name: bzip2\nDescription: bzip2\nVersion: %s\nLibs: -lbz2\n' "$pkgver" > "$pkgdir/usr/lib/pkgconfig/bzip2.pc"; }
