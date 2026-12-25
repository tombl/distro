cp -r /gb /gs /tmp; for t in /fz/fuzz_*; do timeout 60 $t /fz/README.md >/tmp/o 2>&1; echo "R $? $(basename $t)"; done
for t in /mv/*; do $t --tap >/tmp/o 2>&1; echo "R $? $(basename $t) ok=$(grep -c '^ *ok' /tmp/o)"; done
cd /tmp/gb/glib/tests; for t in 1bit-emufutex gwakeup gwakeup-fallback; do timeout 100 ./$t --tap >/tmp/o 2>&1; echo "R $? $t ok=$(grep -c '^ *ok' /tmp/o)"; done
export G_TEST_SRCDIR=/tmp/gs/gio/tests G_TEST_BUILDDIR=/tmp/gb/gio/tests GIO_MODULE_DIR= GIO_LAUNCH_DESKTOP=/tmp/gb/gio/gio-launch-desktop
cd /tmp/gb/gio/tests;  for t in gschema-compile gsettings appinfo desktop-app-info; do timeout 100 ./$t --tap >/tmp/o 2>&1; s=$?; echo "R $s $t ok=$(grep -c '^ *ok' /tmp/o)"; [ $s = 0 ] || tail -4 /tmp/o; done
T=/usr/libexec/installed-tests/glib; $T/mainloop --tap -s /mainloop/recursive_child_sources > /tmp/o 2>&1; echo "R $? mainloop ok=$(grep -c '^ *ok' /tmp/o)"; 
P=/gobject/signals; $T/signals --tap -s $P/all-types -s $P/custom-marshaller  > /tmp/o 2>&1; echo "R $? signals ok=$(grep -c '^ *ok' /tmp/o)"; tail -3 /tmp/o; $T/signals -l | tr '\n' ' '
