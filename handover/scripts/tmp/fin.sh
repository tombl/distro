cd /home/user/workspace/repo; export CHROME=$(ls ~/.agent-browser/browsers/chrome-*/chrome | tail -1) PLAYWRIGHT_BROWSERS_PATH=/nix/store/da4gj319zwm4l2khzd18qwq13x17aj0n-playwright-browsers
U=${1:-http://localhost:5930/}
for e in chromium firefox; do timeout 200 node .amp/in/orb-backup/final.mjs $e $(mktemp -d) $U /tmp/fin-$e.png; done
echo "== stock Firefox 162"; timeout 60 node .amp/in/orb-backup/stock.mjs ~/vsc/ff162/firefox/firefox $U $(mktemp -d)
echo finished
