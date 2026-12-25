cd /home/user/workspace/wt/distroreset
for c in lowland-check-tests-integration browser-tests-check-chromium browser-tests-check-firefox browser-tests-check-webkit browser-tests-check-service-worker browser-tests-check-site-live; do
nix build .#checks.x86_64-linux.$c -L --no-link > /tmp/rc-$c.log 2>&1 && echo "$c pass" || echo "$c FAIL"; done; echo finished
