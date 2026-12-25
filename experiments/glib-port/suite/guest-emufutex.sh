T=/usr/libexec/installed-tests/glib; mkdir -p /tmp/w; cd /tmp/w
$T/spawn-multithreaded --tap -s /gthread/spawn-childs -s /gthread/spawn-childs-threads 2>&1 | grep -v DEBUG | grep "ok "
cp -r /gb /tmp/gw; cd /tmp/gw/glib/tests; timeout 400 ./1bit-emufutex --tap 2>&1 | grep "ok "
