T=/usr/libexec/installed-tests/glib; export G_TEST_DBUS_DAEMON=
ip link set lo up
for t in appmonitor gdbus-names gsubprocess hook iptosmessage mainloop network-monitor signals socket spawn-multithreaded testfilemonitor unix unicode-encoding; do
 mkdir -p /tmp/$t; cd /tmp/$t; bad=""; args=""; n=0
 while [ $n -lt 14 ]; do n=$((n+1))
  timeout 60 $T/$t --tap $args > /tmp/o 2>&1 </dev/null && break
  # the failing case, or the one after the last that ended
  c=$(sed -n 's/^ *not ok \([0-9]* \)*\(\/[^ ]*\).*/\2/p' /tmp/o | tail -1)
  if [ -z "$c" ]; then last=$(sed -n 's/^ *ok [0-9]* \(\/[^ ]*\).*/\1/p' /tmp/o | tail -1); c=$($T/$t -l 2>/dev/null | awk -v l="$last" 'l==""{print;exit} p{print;exit} $0==l{p=1}'); fi
  case " $bad " in *" $c "*) break;; esac
  bad="$bad $c"; args="$args -s $c"
 done
 echo "$t ok=$(grep -c '^ *ok ' /tmp/o) skipflag=$(grep -c '# SKIP' /tmp/o) bad:$bad"
done
