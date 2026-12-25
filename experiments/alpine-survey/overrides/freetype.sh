# With the option that says not to map fonts. Alpine's build also makes the demos.
build() { cd "$srcdir/freetype-$pkgver"; abuild-meson -Dmmap=disabled -Dharfbuzz=disabled . output; meson compile -C output; }
package() { cd "$srcdir/freetype-$pkgver"; DESTDIR="$pkgdir" meson install --no-rebuild -C output; }
