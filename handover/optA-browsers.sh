# usage: optA-browsers.sh [engine...]
cd /home/user/workspace/repo
for e in ${@:-chromium firefox webkit}; do echo "== $e"; sh .amp/in/orb-backup/repro/spec.sh $e kill-busy.spec.js > /tmp/optA-$e.log 2>&1; echo "exit $?"; grep -E 'passed|failed|✘|Received|Expected|^ *[-+] |Error' /tmp/optA-$e.log | head -20; done
echo BROWSERS DONE
