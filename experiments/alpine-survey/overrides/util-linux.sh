# The libraries, which are all that other packages need.
build() { ./configure --build=$CBUILD --host=$CHOST --prefix=/usr --libdir=/usr/lib --disable-shared --enable-static --disable-nls --disable-all-programs --enable-libuuid --enable-libblkid --enable-libmount --enable-libsmartcols --enable-libfdisk --without-python; make; }
package() { make install DESTDIR="$pkgdir"; }
