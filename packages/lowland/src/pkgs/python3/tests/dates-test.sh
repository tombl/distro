#!/bin/busybox sh

# Zip files can't hold a date before 1980, so every installed file needs a later
# one, wherever the user is.
set -e
mount -t proc proc /proc
cd /tmp
for zone in UTC PST8 NZST-12; do
  TZ=$zone python3 -m zipfile -c "$zone.zip" /usr/lib/python3.13/os.py
  python3 -m zipfile -t "$zone.zip"
done
