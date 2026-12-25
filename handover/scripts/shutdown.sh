printf "#!/bin/sh\n" >/tmp/view; chmod +x /tmp/view; mkdir /tmp/b; mv /tmp/view /tmp/b; export PATH=/tmp/b:$PATH
cd /root/project; code .; date
for i in $(seq 40); do sleep 10; wget -q -T 2 -O /dev/null http://127.0.0.1:9888/version || { echo "server gone"; date; break; }; done
tail -3 /root/.vscode-server-oss/server.log; code . && echo "starts again"
