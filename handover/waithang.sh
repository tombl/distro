L=/home/user/workspace/repo/.amp/in/orb-backup/logs/hang.log
for i in $(seq 11); do grep -qE '^END|^node:|Error' $L && break; sleep 5; done; date -u +%T; grep -E '^(main|repo|fix|END)' $L | tail -1; grep -E '^(main|repo) (HUNG|CRASH|ERR)|again|answers' $L
