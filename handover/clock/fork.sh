cd /home/user/workspace/repos/forks; B=/home/user/workspace/repo/.amp/in/orb-backup/clock
S="base new new base base new new base"
for e in chromium firefox webkit; do nix develop .#checks.x86_64-linux.browser-tests-check-$e -c timeout 900 node $B/fork.mjs $e fork $S; done
nix develop .#checks.x86_64-linux.browser-tests-check-chromium -c sh -c "node $B/fork.mjs node fork $S; node $B/fork.mjs node mem $S"
echo FORK DONE
