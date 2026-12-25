cd /home/user/workspace/repo; S=.amp/in/orb-backup/stock.mjs; (cd ~/old1449/b; exec timeout 150 node lowland-vscode/serve.mjs 6400) & sleep 1; U=http://localhost:6400/
echo "== nightly 164"; timeout 45 node $S ~/vsc/ff164/firefox/firefox $U $(mktemp -d)
$(cat /tmp/xvfb-path)/bin/Xvfb :77 -screen 0 1400x900x24 >/dev/null 2>&1 & sleep 1
echo "== 162 in a window"; DISPLAY=:77 timeout 45 node $S ~/vsc/ff162/firefox/firefox $U $(mktemp -d) headful
echo "== 162, worker isolation prefs as Playwright's"; PREFS='{"fission.webContentIsolationStrategy":0}' timeout 45 node $S ~/vsc/ff162/firefox/firefox $U $(mktemp -d)
kill %2; echo finished
