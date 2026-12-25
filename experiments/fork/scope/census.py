import subprocess,re,collections
r=lambda *a:subprocess.run(['git',*a],capture_output=True,text=True,check=True).stdout
fs=[f for f in r('ls-tree','-r','--name-only','origin/main').split('\n') if f.startswith('distro/by-name/') and f.endswith('.patch')]
F=re.compile(r'\b(v?fork|_Fork|clone|posix_spawnp?|bb_clone|forkpty|fork_shim)\b|callback|HAVE_WORKING_FORK',re.I)
M=re.compile(r'mmap|munmap|MAP_(SHARED|PRIVATE)|msync',re.I)
T=collections.defaultdict(lambda:collections.defaultdict(lambda:[0,0])); 
for f in fs:
  L=[l for l in r('show','origin/main:'+f).split('\n') if re.match(r'[+-](?![+-]{2})',l)]
  t='\n'.join(L); n=len(L); a,b=len(F.findall(t)),len(M.findall(t))
  k='fork' if a>b and a>=2 else 'mmap' if b>a or b>=2 else 'other'
  p=f.split('/')[2]; T[k][p][0]+=1; T[k][p][1]+=n
  print(k,n,a,b,f[15:])
for k,v in T.items():
  print('==',k,'patches',sum(x[0] for x in v.values()),'packages',len(v),'changed lines',sum(x[1] for x in v.values()))
  for p,x in sorted(v.items(),key=lambda q:-q[1][1])[:25]: print('   ',p,x)
