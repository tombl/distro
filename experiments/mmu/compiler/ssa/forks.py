from pathlib import Path
import json,subprocess,concurrent.futures,re
D=Path("data")
repos=['bytecodealliance/waffle','portal-co/waffle-']+[f['full_name'] for f in json.load(open(D/'bytecodealliance-forks.json'))]
def get(repo):
 p=D/(repo.replace('/','-')+'.refs')
 if not p.exists():
  r=subprocess.run(['git','ls-remote','--heads','https://github.com/'+repo],capture_output=True,text=True,timeout=40)
  if r.returncode: print(repo,r.stderr[:110]); return
  p.write_text(r.stdout)
 print(repo, ' '.join(line.split('refs/heads/')[-1]+':'+line[:7] for line in p.read_text().splitlines())[:770],flush=True)
with concurrent.futures.ThreadPoolExecutor(3) as exe:list(exe.map(get,repos))
