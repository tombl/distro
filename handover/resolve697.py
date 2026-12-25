import re,json
p="CHANGELOG.md"; s=open(p).read()
s=re.sub(r"<<<<<<< HEAD\n(.*?)=======\n.*?>>>>>>> [^\n]*\n",lambda m:m[1],s,flags=re.S)
old='''- A program that computes without system calls no longer holds up starting other
  programs, connections from the host, `ps`, `top` or reads of `/proc/cpuinfo`
  while another CPU is free.
'''
assert old in s
s=s.replace(old,'''- A signal ends a program that computes without system calls. Such a program no
  longer holds up others on its CPU, connections from the host, `ps`, `top`,
  `sync` or `poweroff`.
''')
open(p,"w").write(s)
h=json.load(open("/tmp/khash"))["hash"]
p="distro/by-name/linux/package.nix"; s=open(p).read()
s=re.sub(r"<<<<<<< HEAD\n.*?>>>>>>> [^\n]*\n",f'    rev = "3a7cbfb3494052d6065de1e5cd9c11702373849f";\n    hash = "{h}";\n',s,flags=re.S)
open(p,"w").write(s)
