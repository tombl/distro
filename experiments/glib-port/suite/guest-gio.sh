mkdir -p /tmp/src/glib-2.90.3; cp -r /gb /tmp/gw; cp -r /gs/* /tmp/src/glib-2.90.3/
export G_TEST_SRCDIR=/tmp/src/glib-2.90.3/gio/tests G_TEST_BUILDDIR=/tmp/gw/gio/tests GIO_MODULE_DIR= GIO_LAUNCH_DESKTOP=/tmp/gw/gio/gio-launch-desktop
cd /tmp/gw/gio/tests;  for t in gschema-compile gsettings appinfo desktop-app-info; do timeout 100 ./$t --tap >/tmp/o 2>&1; s=$?; echo "R $s $t ok=$(grep -c '^ *ok' /tmp/o)"; [ $s = 0 ] || tail -4 /tmp/o; done
