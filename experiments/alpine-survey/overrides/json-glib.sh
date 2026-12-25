# Alpine's build without introspection, which runs what it builds.
build() { abuild-meson --default-library=static -Dintrospection=disabled -Dgtk_doc=disabled -Dman=false -Dtests=false . output; meson compile -C output; }
package() { DESTDIR="$pkgdir" meson install --no-rebuild -C output; }
