build() { make -C lib liblz4.a BUILD_SHARED=no; }
package() { make -C lib install BUILD_SHARED=no PREFIX=/usr DESTDIR="$pkgdir"; }
