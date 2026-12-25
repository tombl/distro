import subprocess,json
s=json.loads(subprocess.check_output(["gh","pr","view","709","--json","body"],text=True))["body"].replace("\r\n","\n")
def sub(a,b):
    global s
    assert s.count(a)==1,(s.count(a),a); s=s.replace(a,b)
sub("- `connect()` over TCP waits up to 30 seconds for ARP and then up to 29 for the guest to accept, so at most 59 seconds in place of 29. A guest that never comes up takes 30.\n",
"- `connect()` over TCP gives up after 30 seconds, on main after 29. That one limit covers both the ARP answer and the guest accepting. With ARP answered after 28.5 seconds and every SYN lost, it took 30.0 seconds. No test in the PR covers this, because it would take 30 seconds to run.\n")
sub("Merged with #708, which it doesn't conflict with, the integration check and the Chromium tests pass too.","The speeds were measured before #708 merged.")
open(".amp/in/orb-backup/pr.md","w").write(s)
