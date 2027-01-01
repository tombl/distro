#!/usr/bin/env bash
# init.sh TEST...: prints an /init that runs each /t/TEST under /bin/qemu.
# It prints "::T name status md5-of-stdout" per test, or "::T name hang" after LIMIT tenths of a second.
cat <<X
#!/bin/busybox sh
bb=/bin/busybox
\$bb mount -t proc p /proc; \$bb mount -t tmpfs t /tmp; \$bb mount -t devtmpfs d /dev; cd /tmp
for t in $*; do
  \$bb rm -f rc
  ( /bin/qemu /t/\$t > o 2> e < /dev/null; echo \$? > rc.n; \$bb mv rc.n rc ) &
  i=0; while [ ! -f rc ] && [ \$i -lt ${LIMIT:-40} ]; do \$bb usleep 100000; i=\$((i+1)); done
  if [ -f rc ]; then
    echo "::T \$t \$(\$bb cat rc) \$(\$bb md5sum < o | \$bb cut -d' ' -f1) \$(\$bb tail -c 120 e | \$bb tr '\n' ' ')"
  else echo "::T \$t hang"; fi
done
\$bb poweroff -f
X
