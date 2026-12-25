cd /home/user/workspace/repo; F=~/vsc/ff162/firefox/firefox; S=.amp/in/orb-backup/stock.mjs; O=http://localhost:5912/
which Xvfb; echo "DISPLAY=$DISPLAY"; 
echo "== headful"; timeout 60 xvfb-run -a node $S $F $O $(mktemp -d) headful
echo "== portal, https"; timeout 60 node $S $F PORTAL_URL/ $(mktemp -d)
echo "== fission off"; PREFS='{"fission.autostart":false}' timeout 60 node $S $F $O $(mktemp -d)
echo "== service workers off"; PREFS='{"dom.serviceWorkers.enabled":false}' timeout 60 node $S $F $O $(mktemp -d)
echo finished
