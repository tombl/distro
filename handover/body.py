import subprocess,json
s=json.loads(subprocess.check_output(["gh","pr","view","709","--json","body"],text=True))["body"].replace("\r\n","\n")
def sub(a,b):
    global s
    assert s.count(a)==1,(s.count(a),a); s=s.replace(a,b)
sub("- Two new tests. One pings","- Three new tests. One pings")
sub("It fails if the host doesn't end them.\n","It fails if the host doesn't end them. The third writes to a UDP channel before the guest is up and again after: the first datagram is lost, the later one is answered.\n")
sub("Only the ping and the first limit below differ.","Of these, only the ping and the first limit below differ.")
a=s.index("- With ARP, a guest can claim"); b=s.index("Look hardest at")
s=s[:a]+'''- A guest can claim another guest's address with ARP, and then gets the connections that the host opens to it. That isn't new in kind: on main, a guest that takes another's MAC and IP address gets them too, which I tested. The docs for `createNetwork()` now say that guests on one network trust each other, and that separate networks keep them apart.
- A guest that changes its MAC address gets no answer from the host at all, because `createNetwork()` knows its port only by that address. On main the host still answered its ARP requests, but DNS already timed out and its TCP connections were ignored.
- A UDP write to a guest whose network isn't up waits until the guest answers ARP, for up to 30 seconds, and then drops the datagram. On main the datagram was lost at once.
- `connect()` over TCP waits up to 30 seconds for ARP and then up to 29 for the guest to accept, so at most 59 seconds in place of 29. A guest that never comes up takes 30.

'''+s[b:]
open(".amp/in/orb-backup/pr.md","w").write(s)
