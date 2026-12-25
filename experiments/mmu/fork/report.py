from pathlib import Path
import math

def summary(v):
    v = sorted(v)
    return '/'.join(f'{i:g}' for i in (v[math.ceil(.5*len(v))-1],v[math.ceil(.9*len(v))-1],v[-1]))

print("Nearest rank p50/p90/max. Each cold row gives parent, child and waitpid elapsed from the same point.")
for depth in (0,14,62):
    for method in ('direct','capture'):
        logs=sorted(Path('logs').glob(method+'-*.log'))
        assert len(logs)==4
        def get(kind):
            all_samples=[]
            for log in logs:
                lines=log.read_text().splitlines()
                assert 'RESULT=0' in lines
                samples=[[int(k) for k in l.split()[3:]] for l in lines if l.startswith(f'{kind} {depth} ')]
                assert len(samples)=={'cold':41,'hot':21}[kind]
                all_samples.extend(samples)
            return list(zip(*all_samples))
        cold=get('cold')
        print(f'{depth+3:2} {method:7} nofork ns {summary(get("hot")[0])} cold µs',*(summary([x/1000 for x in z]) for z in cold))
