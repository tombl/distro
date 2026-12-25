# usage: optA-browsers.sh [engine...]
cd /home/user/workspace/repo
for e in ${@:-chromium firefox webkit}; do echo "== $e"; sh .amp/in/orb-backup/repro/spec.sh $e busy-cases.spec.js > /tmp/cases-$e.log 2>&1; echo "exit $?"; grep -E 'passed|failed|✘|Received|Expected|^ *[-+] |Error' /tmp/cases-$e.log | head -20; done
echo CASES DONE
for a in "killBusyDisk 4" "busyCpuDisk 1" "busyCpuDisk 2"; do echo "== node $a"; sh .amp/in/orb-backup/repro/vm.sh $a > "/tmp/cases-node-${a% *}-${a#* }.log" 2>&1; echo "exit $?"; tail -3 "/tmp/cases-node-${a% *}-${a#* }.log"; done; echo ALL DONE
