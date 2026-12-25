import subprocess
def gh(*a): return subprocess.run(["gh",*a],check=True,capture_output=True,text=True).stdout
get=lambda: gh("pr","view","8","-R","tombl/busybox","--json","body","--jq",".body").replace("\r\n","\n").rstrip("\n")
b=get()
s="**Our patches, one by one.**"; h="distro doesn't build `hush`, so its part isn't tested there.\n\n"; d="<details><summary>Commands</summary>\n\n"
for x in (s,h,d): assert b.count(x)==1,x
i=b.index(s); j=b.index(h); k=b.index(d)
assert i<j<k and j+len(h)==k
b=(b[:i]+"Of our 14 older patches, eight are the same apart from surrounding code, four are adapted, one is partly dropped and one had already been replaced. "+h
   +"<details><summary>Our patches one by one, and the commands</summary>\n\n"+b[i:j]+"**Commands**\n\n"+b[k+len(d):])
open("/tmp/bb8.md","w").write(b+"\n")
gh("pr","edit","8","-R","tombl/busybox","--body-file","/tmp/bb8.md")
assert get()==b
print(b[:b.index("**Our patches, one by one.**")]); print("...",b[b.index("</details>"):])
