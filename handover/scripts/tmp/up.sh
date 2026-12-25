cd /home/user/workspace/repo; export CHROME=$(ls ~/.agent-browser/browsers/chrome-*/chrome | tail -1) PLAYWRIGHT_BROWSERS_PATH=/nix/store/da4gj319zwm4l2khzd18qwq13x17aj0n-playwright-browsers
T=~/tomclone/lowland-vscode-demo; PC=$(mktemp -d); PF=$(mktemp -d); U=http://localhost:6100/
(cd $T; exec timeout 70 node lowland-vscode/serve.mjs 6100) & sleep 1
echo "== old copy $(git -C $T log -1 --format=%h)"; timeout 30 node .amp/in/orb-backup/final.mjs chromium $PC $U /tmp/u0.png quick; timeout 55 node .amp/in/orb-backup/final.mjs firefox $PF $U /tmp/u1.png quick
wait
cd $T; git fetch -q --depth 1 ${FROM:-$HOME/workspace/bundle/branch} demo/vscode-bundle; git reset -q --hard FETCH_HEAD; rm -rf lowland-vscode; cat lowland-vscode.tar.zst.* | zstd -dc | tar -xf -
(exec timeout 60 node lowland-vscode/serve.mjs 6100) & sleep 1; cd ~/workspace/repo
echo "== updated to $(git -C $T log -1 --format=%h), same profiles"; timeout 28 node .amp/in/orb-backup/final.mjs chromium $PC $U /tmp/u2.png quick; timeout 30 node .amp/in/orb-backup/final.mjs firefox $PF $U /tmp/u3.png quick; wait; echo finished
