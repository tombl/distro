for e in webkit chromium firefox; do nix develop .#checks.x86_64-linux.browser-tests-check-$e -c timeout 100 node .amp/in/orb-backup/clock/e2e.mjs $e sleep base new naive; done
nix develop .#checks.x86_64-linux.browser-tests-check-chromium -c timeout 60 node .amp/in/orb-backup/clock/e2e.mjs node sleep base new
echo DONE
