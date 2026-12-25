# progress of the 300-page comparison, with a verdict for each hung page
date -u +%H:%M; amp orb service status webkit-hang 2>&1 | head -3
grep -aE 'HUNG at|CRASH|ERROR|KEPT|page answers|still stuck|runner|dump failed|END' /tmp/hang/log; grep -a '{' /tmp/hang/log | tail -1
for f in $(ls /tmp/hang/*hung-stacks-*.txt 2>/dev/null); do python3 /home/user/workspace/repo/.amp/in/orb-backup/webkit-hang/verdict.py $f; done
free -g | sed -n 2p
