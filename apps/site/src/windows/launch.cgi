#!/bin/sh
set -eu
[ "$REQUEST_METHOD" = POST ] || exit 1
read -r LOWLAND_DISPLAY
export LOWLAND_DISPLAY
cd /root
/usr/bin/@command@ </dev/null >/dev/null 2>&1 &
printf 'Content-Type: text/plain\r\n\r\nstarted\n'
