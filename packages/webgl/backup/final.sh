cd /home/user/workspace/repo/.amp/in/orb-backup; export GLPORT=8096
for s in refuse 5 churn; do for b in chromium firefox webkit; do echo "=== $b $s"
if [ $b = chromium ]; then timeout 90 node limit.mjs $b $s; else timeout 90 bash limit.sh $b $s; fi 2>&1 | grep -v Skipping; done; done
for x in "0 32" "1024 1" "1024 8" "1024 32" "12000 8"; do set -- $x; for b in chromium firefox webkit; do for port in 8096 8095; do
if [ $b = chromium ]; then timeout 120 node mem.mjs $b $port $1 $2; else DISPLAY=:9 timeout 120 bash mem.sh $b $port $1 $2; fi 2>&1 | grep -v Skipping; done; done; done; echo FINAL DONE
