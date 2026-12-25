cd /home/user/workspace/repos/bench102; D=/home/user/workspace/repo/.amp/in/orb-backup/bench102; export IMAGE=/home/user/workspace/repos/bench-image
# realise every environment first, so nothing downloads while timing
for e in chromium firefox webkit; do nix develop .#checks.x86_64-linux.browser-tests-check-$e -c true; done
nix develop .#checks.x86_64-linux.browser-tests-check-chromium -c sh -c "node $D/run.mjs node 10; node $D/run.mjs node 8 rss"
for e in chromium firefox webkit; do nix develop .#checks.x86_64-linux.browser-tests-check-$e -c node $D/run.mjs $e 10; done
echo ALL DONE
