mkdir -p /tmp/src/glib-2.90.3; cp -r /gb /tmp/gw; cp -r /gs/* /tmp/src/glib-2.90.3/; T=/usr/libexec/installed-tests/glib
(export G_TEST_SRCDIR=/tmp/src/glib-2.90.3/gio/tests G_TEST_BUILDDIR=/tmp/gw/gio/tests GIO_MODULE_DIR=
cd /tmp/gw/gio/tests; K=/gsettings/keyfile; timeout 60 ./gsettings --tap -s $K -s $K/explicit-path -s $K/empty-path -s $K/long-path -s $K/outside-root-path -s $K/no-root-group >/tmp/o 2>&1; echo "R $? gsettings ok=$(grep -c '^ *ok' /tmp/o)";  grep -v DEBUG /tmp/o | tail -2)
P=/gobject/signals; $T/signals --tap -s $P/all-types -s $P/emitv -s $P/custom-marshaller > /tmp/o 2>&1; echo "R $? signals ok=$(grep -c '^ *ok' /tmp/o)"; grep -v DEBUG /tmp/o | tail -2
cd /tmp/gw/glib/tests; for t in gwakeup gwakeup-fallback; do timeout 100 ./$t --tap >/tmp/o 2>&1; echo "R $? $t ok=$(grep -c '^ *ok' /tmp/o)"; done
timeout 200 $T/mainloop --tap -s /mainloop/recursive_child_sources > /tmp/o 2>&1; echo "R $? mainloop ok=$(grep -c '^ *ok' /tmp/o)"; grep -v DEBUG /tmp/o | tail -2
timeout 300 ./1bit-emufutex --tap >/tmp/o 2>&1; echo "R $? emufutex ok=$(grep -c '^ *ok' /tmp/o)"
