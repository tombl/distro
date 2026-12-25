import subprocess,re,sys
# corrections made by hand after reading census.py output: name -> kind
fix={'bash/wasm-coproc-clone':'fork','bash/wasm-execute-callbacks':'fork','bash/wasm-null-command-clone':'fork','util-linux/fileutils-callback-clone':'fork','util-linux/pager-callback-clone':'fork','util-linux/readprofile-posix-spawn':'fork','util-linux/libblkid-no-fork':'fork',
'rustc-wasm-linux/patches/0002-Add-wasm32-and-wasm64-unknown-linux-musl-targets':'other','rust-toolchain/libc-wasm32-linux':'other','ltp/forkless-library':'both','vim/wasm-sys-wait':'other','util-linux/pty-session-drain':'other',
'erofs-utils/fragments-no-mmap':'mmap','util-linux/cramfs-no-mmap':'mmap','util-linux/dmesg-no-mmap':'mmap','util-linux/libblkid-no-mmap':'mmap','util-linux/look-no-mmap':'mmap','util-linux/fincore-cachestat':'mmap','zstd/mmap':'mmap'}
out=subprocess.run([sys.executable,'census.py'],cwd='/home/me/src/distro',capture_output=True,text=True) if 0 else subprocess.run([sys.executable,'/var/tmp/2026-12-22-fork-scope/census.py'],cwd='/home/me/src/distro',capture_output=True,text=True)
T={}
for l in out.stdout.split('\n'):
  m=re.match(r'(fork|mmap|other) (\d+) \d+ \d+ (\S+)\.patch$',l)
  if m:
    k=fix.get(m[3],m[1]); t=T.setdefault(k,[0,0,set()]); t[0]+=1; t[1]+=int(m[2]); t[2].add(m[3].split('/')[0])
for k,t in T.items(): print(k,'patches',t[0],'lines',t[1],'packages',len(t[2]),sorted(t[2]))
