for e in webkit chromium firefox; do nix develop .#checks.x86_64-linux.browser-tests-check-$e -c node .amp/in/orb-backup/clock/e2e.mjs $e sleep base new naive; done
nix develop .#checks.x86_64-linux.browser-tests-check-chromium -c node .amp/in/orb-backup/clock/e2e.mjs node sleep base new
for e in webkit chromium firefox; do nix develop .#checks.x86_64-linux.browser-tests-check-$e -c node .amp/in/orb-backup/clock/e2e.mjs $e perf base new new base base new new base base new; done
nix develop .#checks.x86_64-linux.browser-tests-check-chromium -c node .amp/in/orb-backup/clock/e2e.mjs node perf base new new base base new new base base new
echo ALL DONE
