"""Check logs against artifacts and derive exact, machine-readable totals."""
import csv
import hashlib
import json
import re
from pathlib import Path
from statistics import median

def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()

def logs(name):
    return Path('logs', name).read_text()

modules = ['clang', 'busybox', 'rg', 'sqlite', 'timer']
out = dict(inputs={}, trials={}, counts={}, plans={}, emitted={}, cold={}, reference_boot={})
for name in modules:
    path = Path('inputs', name+'.wasm')
    out['inputs'][name] = dict(bytes=path.stat().st_size, sha256=sha(path))
    trials = out['trials'][name] = {}
    for p in sorted(Path('data').glob(name+'.*.json')):
        t = json.loads(p.read_bytes())
        arm = t['arm']
        if p.name != f'{name}.{arm}.json':
            continue
        trials[arm] = t
        assert t['input'] == path.stat().st_size
        if not t['rc']:
            assert t['node'] and Path('out',name+'.'+arm).stat().st_size == t['output']
            if t['identical']:
                assert sha('out/'+name+'.'+arm) == out['inputs'][name]['sha256']
        match = re.search(r'^edge copies .* (\[.*\])$',logs(name+'.'+arm),re.M)
        if match:
            t['transfer'] = dict(zip(('args','same_slot','written_B','same_slot_B'),json.loads(match[1])))
    for arm in ('reencode','bin','binssa','walrus','wirm','waffle'):
        assert trials[arm]['node']
    assert trials['portal']['rc']
    plans = out['plans'][name] = {}
    for v in ('linear','ssa'):
        s = logs(name+'.'+v)
        d = {k:int(n) for k,n in re.findall(r'(sites|bodies|lifted|covered|pairs|extra|missed) (\d+)',s)}
        assert d['pairs'] * 4 == Path('out/'+name+'.'+v+'.plan').stat().st_size
        plans[v] = d
    assert plans['linear']['pairs']+plans['ssa']['extra']-plans['ssa']['missed'] == plans['ssa']['pairs']
    if name == 'timer':
        continue
    emitted = out['emitted'][name] = {}
    for v in ('direct','linear','ssa'):
        region, summary = logs('splice-'+name+'-'+v).splitlines()
        _, original, final, metrics = region.split(maxsplit=3)
        d = json.loads(summary)
        d.update(json.loads(metrics))
        assert int(original) == path.stat().st_size and int(final) == d['bytes'] and d['ok']
        assert d['covered']+d['ordinary'] == plans['linear']['sites']
        d['static_checks_saved'] = d['covered'] - d['guards']
        emitted[v] = d
    if name != 'clang':
        assert len(set(e['hash'] for e in emitted.values())) == 1

for row in csv.DictReader(open('data/clang.counts'),delimiter=' '):
    path = Path(row.pop('file'))
    r = {k:int(n) for k,n in row.items()}
    assert sum(r[k] for k in 'decl get set tee brif control scalar call const alu other header'.split()) == r['size'] == path.stat().st_size
    r.update(local_ops_B=r['get']+r['set']+r['tee'], control_B=r['brif']+r['control'])
    out['counts'][path.suffix[1:]] = r

reference = '7ccaeb7542157689825599e66c94c8994fa6cf2e6c92d0ebdb8fac0f768a38b8  hello.o'
def good(log):
    return reference in log and 'RESULT=0' in log
for v in 'source reencode walrus wirm normalized binssa waffle fork fixed fixednoid'.split():
    ok = good(logs('boot-'+v))
    assert ok == (v != 'wirm')
    out['reference_boot'][v] = ok
for v, record in out['emitted']['clang'].items():
    times, loads, spawn = [], [], []
    for suffix in ('','-1','-2'):
        s = logs('boot-splice-'+v+suffix)
        assert good(s)
        assert f"REGION {out['inputs']['clang']['bytes']} {record['bytes']} " in s
        wall, process = re.search(r'^TIMING hello 0 (\d+) (\d+) ',s,re.M).groups()
        times.append(int(wall)/1e6)
        spawn.append(int(process)/1e6)
        loads.append(float(re.search(r'^LOAD 64642780 cold ([.\d]+)',s,re.M)[1])/1e3)
    out['cold'][v] = dict(guest_s=times,load_s=loads,spawn_s=spawn,median_s=median(times),median_load_s=median(loads))
    print(v, record['static_checks_saved'], record['bytes'], out['cold'][v])
for a in ('waffle','fork','merge','phi','fixed','fixednoid','binssa'):
    n = out['counts'][a]
    print(a,n['size'],n['local_ops_B'],n['control_B'],n['decl'],n['adjacent'])
Path('results.json').write_text(json.dumps(out, indent=2)+'\n')
