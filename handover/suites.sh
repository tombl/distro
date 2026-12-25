b() { nix build .#checks.x86_64-linux.$1 -L >/tmp/c-$1.log 2>&1; echo "$1 exit $?"; }
b formatting; b lowland-check-tests-integration; b runner-check-tests
for e in chromium firefox webkit service-worker site-live; do b browser-tests-check-$e; done
for e in chromium firefox; do b bridge-site-check-$e; done
echo all done
