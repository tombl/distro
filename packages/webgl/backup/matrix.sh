cd /home/user/workspace/repo/.amp/in/orb-backup
for kb in ${KB:-0 1024 12000}; do for b in chromium firefox webkit; do for port in 8094 8095; do
  n="1 8 32"; [ $kb = 12000 ] && n="8"
  if [ $b = chromium ]; then (unset LD_LIBRARY_PATH; timeout 240 node mem.mjs $b $port $kb $n); else DISPLAY=:9 timeout 300 bash mem.sh $b $port $kb $n; fi 2>&1 | grep -v Skipping
done; done; done; echo MATRIX DONE
