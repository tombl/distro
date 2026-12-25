import sys,os,subprocess as sp, resource,json,pathlib, time
from pathlib import Path
def run(cmd,path,affinity):
  def limits():
    resource.setrlimit(resource.RLIMIT_AS,(7*1024**3,)*2)
    resource.setrlimit(resource.RLIMIT_CORE,(0,0))
    resource.setrlimit(resource.RLIMIT_STACK,(49152*1024,)*2)
    os.sched_setaffinity(0,{affinity})
  with path.open('wb') as log:
    st=time.monotonic()
    p=sp.Popen(cmd,env={**os.environ,'BINARYEN_CORES':'1','RAYON_NUM_THREADS':'1'},stdout=log,stderr=sp.STDOUT,preexec_fn=limits)
    pid,rc,usage=os.wait4(p.pid,0)
    p.returncode=os.waitstatus_to_exitcode(rc)
    return {'rc':p.returncode,'wall_s':round(time.monotonic()-st,4),'user_s':round(usage.ru_utime,4),'sys_s':round(usage.ru_stime,4),'rss_KiB':usage.ru_maxrss}
for name in sys.argv[1].split(','):
 i=f'inputs/{name}.wasm'
 for arm in sys.argv[2].split(','):
  o=f'out/{name}.{arm}';log=Path(f'logs/{name}.{arm}');stat=Path(f'data/{name}.{arm}.json')
  if stat.exists():continue
  if arm.startswith('bin'):
   cmd=['wasm-opt',i,'-o',o]+{'bin':[],'binssa':['--ssa'],'binO':['-O']}[arm]
   if name=='rg': cmd+=['--enable-threads','--enable-bulk-memory','--enable-exception-handling','--enable-mutable-globals','--enable-sign-ext','--enable-reference-types','--enable-multivalue','--enable-nontrapping-float-to-int','--enable-simd','--enable-bulk-memory-opt']
  elif arm in ['wirm','reencode','walrus']:
   cmd=['tools/target/release/round',arm,i,o]
  elif arm in ['waffle','opt','noid','noidopt']:
   cmd=['out/noid' if 'noid' in arm else 'out/waffle',i,o,'opt' if 'opt' in arm else 'plain']
  elif arm in ['fixed','phi','merge','fixednoid','fixedfork']:
   cmd=['out/'+('fixednoid' if arm=='fixednoid' else 'fixedfork' if arm=='fixedfork' else 'fixed'),i,o,arm if arm in ['phi','merge'] else 'opt']
  elif arm=='portal':
   cmd=['portal/target/release/ll-portal',i,o]
  elif arm=='fork':
   cmd=['out/fork',i,o,'plain']
  else:raise ValueError(arm)
  data={'name':name,'arm':arm,'cmd':cmd,'input':os.stat(i).st_size,**run(cmd,log,int(os.environ.get('BENCH_CORE','0')))}
  if not data['rc']:
   data['output']=os.stat(o).st_size
   data['identical']=Path(i).read_bytes()==Path(o).read_bytes()
   data['node']=not sp.run(['node','-e','const b=require("fs").readFileSync(process.argv[1]);process.exit(+!WebAssembly.validate(b))',o]).returncode
  stat.write_text(json.dumps(data,indent=2)+'\n')
  print(name,arm,'rc',data['rc'],'bytes',data.get('output'),'Node',data.get('node'),'wall',data['wall_s'],'RSS',data['rss_KiB'],flush=True)
