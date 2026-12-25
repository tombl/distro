# lowland/pkgs' own flags, so that what needs OpenSSL can be tried although Alpine's build of it fails.
build() {
    CROSS_COMPILE= perl ./Configure linux-generic32 CC="$CC" AR="$AR" RANLIB="$RANLIB" -DHAVE_FORK=0 --prefix=/usr --libdir=lib --openssldir=/etc/ssl \
        no-shared no-dso no-dynamic-engine no-async no-afalgeng no-secure-memory no-tests
    make build_libs
}
package() { make DESTDIR="$pkgdir" install_dev; }
