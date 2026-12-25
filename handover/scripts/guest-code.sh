mkdir -p /tmp/b; printf "#!/bin/sh\necho view \$1 >>/tmp/views\n" >/tmp/b/view; chmod +x /tmp/b/view; export PATH=/tmp/b:$PATH
cd /root/project; (time code .) 2>&1; sleep 1; (time code src/machine/index.ts) 2>&1; sleep 1; cat /tmp/views
wget -q -O - http://127.0.0.1:9888/version; echo
echo page bytes $(wget -q -O - "http://127.0.0.1:9888/?folder=/root/project" | wc -c)
free -m | head -2; ps -o pid,rss,args | grep "[u]sr/lib/code"
cat /root/.vscode-server-oss/server.log
