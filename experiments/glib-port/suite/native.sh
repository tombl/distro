set -e
cd /w/glib-2.90.3
meson setup b --default-library=static --prefix=/usr -Dtests=true -Dselinux=disabled -Dlibmount=disabled -Dman-pages=disabled -Dintrospection=disabled -Dnls=disabled -Dsysprof=disabled -Dc_link_args=-static -Dcpp_link_args=-static --prefer-static > setup.log 2>&1 || { tail -30 setup.log; exit 1; }
nice ninja -C b -k0 > build.log 2>&1; tail -5 build.log
