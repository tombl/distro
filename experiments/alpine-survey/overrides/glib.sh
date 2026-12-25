# Alpine builds GLib twice, for introspection, which runs what it builds. This is GLib alone.
build() {
    abuild-meson --default-library=static -Dman-pages=disabled -Dlibmount=disabled -Dselinux=disabled -Dtests=false -Dglib_debug=disabled -Dintrospection=disabled -Dnls=disabled -Dxattr=false . output
    ninja -C output ${NINJA_K:+-k0}
}
