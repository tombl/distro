cd /usr/libexec/installed-tests/json-glib-1.0; for t in *; do [ -x $t ] && [ -f $t ] && case $t in *.json) ;; *) ./$t > /tmp/o 2>&1; echo "$? $t $(grep -c '^ok' /tmp/o)";; esac; done
