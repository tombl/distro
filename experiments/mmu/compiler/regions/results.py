import math,re,json,sys
from pathlib import Path
root=Path(__file__).parent
def pct(xs,q):
 return sorted(xs)[math.ceil(q*len(xs))-1]
def run(quiet=False):
 outputs={};hashes={}
 for task in ('parse','make'):
  for eng in ('node','firefox'):
   for m in ('ccstock','lrbase','lrfields','lrpair'):
    k=f'{task}-{eng}-{m}'
    p=root/(k+'.log')
    if not p.exists():continue
    parts=[(p,10)]
    if task=='make' and eng=='firefox' and 'RESULT=0' not in p.read_text():
     parts=[(f,2) for f in sorted(root.glob('short-'+m+'-*.log')) if 'RESULT=0' in f.read_text()]
     if len(parts)!=5:
      if m!='ccstock' or not (root/'short-ccstock-7.log').exists() or not parts:continue
      assert 0<len(parts)<5
    if not all(f.exists() and 'RESULT=0' in f.read_text() and f.with_suffix('.stat').exists() for f,_ in parts):continue
    counters=[0]*8;times=[];spawns=[]
    for f,count in parts:
     log=f.read_text()
     assert log.count('COUNT_START')==log.count('COUNT_END')==1,k
     assert log.count('Events enabled')==1 and 'Events disabled' in log.split('Events enabled')[1],k
     if eng=='firefox':assert log.count('pmu-enable')==log.count('pmu-disable')==1,k
     sec=log.split('COUNT_START')[1].split('COUNT_END')[0]
     tup=[s.split() for s in sec.splitlines() if s.startswith('TIMING ')]
     assert len(tup)==count and all(t[-1]=='0' for t in tup),k
     times.extend(int(t[3])/1e3 for t in tup)
     spawns.extend(int(t[4])/1e3 for t in tup)
     if task=='make':
      assert 'ZLIB_VERIFIED' in log
      for name in ['example','libz.a']:
       digests=re.findall(r'^([0-9a-f]{64})  '+re.escape(name)+'$',log,re.M)
       assert len(digests)==count+1 and len(set(digests))==1,(k,name,digests)
       assert hashes.setdefault(name,digests[0])==digests[0],(k,name,digests[0],hashes)
     lines=[l.split(',') for l in f.with_suffix('.stat').read_text().splitlines() if 'cpu_core/' in l]
     assert len(lines)==8 and min(float(l[4]) for l in lines)>99,(k,lines)
     counters=[a+int(l[0]) for a,l in zip(counters,lines)]
    assert len(times)==10 or k=="make-firefox-ccstock"
    c,i,ic,it,stalls,br,miss,loads=(v/len(times) for v in counters)
    out={'n':len(times),'windows':[f.stem for f,_ in parts],'samples_ms':times,'p50':pct(times,.5),'p90':pct(times,.9),'max':max(times),'spawn':pct(spawns,.5),
         'cyclesB':c/1e9,'insB':i/1e9,'ipc':i/c,'icache':ic*100/c,'itlb':it*100/c,
         'loadbound':stalls*100/c,'branchB':br/1e9,'missM':miss/1e6,'loadsB':loads/1e9}
    if task=='parse':out['insperbyte']=i/2403086
    if len(times)<10:
     for field in ('p50','p90','spawn'):out.pop(field)
    outputs[k]=out
    if not quiet:print(k, ' '.join(f'{a}={b:.2f}' for a,b in out.items() if isinstance(b,(int,float))))
 return outputs,hashes
if __name__=='__main__':
 d,h=run()
 if len(d)==16 or (len(d)==15 and (root/'short-ccstock-7.log').exists()):
  status='PASS' if sum(v['n'] for v in d.values())==160 else 'INCOMPLETE Firefox NOMMU build control'
  print(status,h)
  (root/'results.json').write_text(json.dumps({'status':status,'commands':d,'hashes':h},indent=2)+'\n')
