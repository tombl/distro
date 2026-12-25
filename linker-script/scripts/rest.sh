#!/usr/bin/env bash
# Runs each check on its own, so its disk image can be collected before the next.
cd /home/user/wt/distro-test; : > /tmp/rest.txt
grep -oE "checks.x86_64-linux.[a-z0-9-]+', build" /tmp/check.log | sed "s/checks.x86_64-linux.//;s/', build//" | sort -u > /tmp/rest-list.txt
while read -r c; do
 [ "$(df --output=avail -BG / | tail -1 | tr -dc 0-9)" -lt 9 ] && nix-collect-garbage >/dev/null 2>&1
 if nix build .#checks.x86_64-linux.$c --no-link -L > /tmp/rest.$c.log 2>&1; then echo "PASS $c"; else echo "FAIL $c"; fi >> /tmp/rest.txt
done < /tmp/rest-list.txt; echo FINISHED >> /tmp/rest.txt
