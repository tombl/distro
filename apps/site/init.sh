#!/bin/busybox sh
set -eu

export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
hostname lowland
mkdir -p /run /tmp /root
chmod 0700 /root
chmod 1777 /tmp
# The session and launcher are guest applications. The host shuts down the
# machine when this foreground service exits.
exec httpd -f -p "$LOWLAND_PORT" -h /www
