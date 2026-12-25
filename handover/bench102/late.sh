cd /home/user/workspace/repos/bench102; D=/home/user/workspace/repo/.amp/in/orb-backup/bench102; export IMAGE=/home/user/workspace/repos/bench-image
nix develop .#checks.x86_64-linux.browser-tests-check-chromium -c sh -c "node $D/run.mjs node 6 rss; node $D/run.mjs node 12 late; node $D/run.mjs chromium 8 late"
echo ALL DONE
