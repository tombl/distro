# The library, which is all that other packages need. The program calls mmap().
build() { make -C lib libzstd.a libzstd.pc PREFIX=/usr; }
package() { make -C lib install-static install-includes install-pc PREFIX=/usr DESTDIR="$pkgdir"; }
