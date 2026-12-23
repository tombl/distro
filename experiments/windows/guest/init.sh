#!/bin/sh
set -eu

# Both services belong to this machine. The parent embeds only one of them.
hostname lowland
mkdir -p /tmp
chmod 0700 /root
: >/root/notes.txt
httpd -f -p 8080 -h /www &
httpd -f -p 8081 -h /www &
wait
