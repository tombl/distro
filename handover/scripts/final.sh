#!/bin/bash
# Every row of the report, one after another, into /tmp/final.
E=/home/user/workspace/repo/.amp/in/orb-backup; mkdir -p /tmp/final; rm -f /tmp/final/*
export SHOT=/tmp/final/last.png
for i in 1 2 3; do timeout 120 $E/native-measure.sh >/tmp/final/native$i 2>/tmp/final/native$i.err; done
for i in 1 2 3; do timeout 280 $E/guest-measure.sh >/tmp/final/chromium$i 2>/tmp/final/chromium$i.err; done
for i in 1 2; do PLAYWRIGHT_BROWSERS_PATH=/nix/store/da4gj319zwm4l2khzd18qwq13x17aj0n-playwright-browsers timeout 280 $E/guest-measure.sh firefox >/tmp/final/firefox$i 2>/tmp/final/firefox$i.err; done
for i in 1 2; do bash $E/webkit.sh >/tmp/final/webkit$i 2>/tmp/final/webkit$i.err; done
touch /tmp/final/done
