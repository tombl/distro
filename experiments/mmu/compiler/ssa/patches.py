"""Create standalone, apply-checked diffs against the snapshot in data/upstream.tgz."""
from difflib import unified_diff
from pathlib import Path
from tempfile import TemporaryDirectory
import subprocess, shutil
old, new = Path('src/upstream'), Path('waffle')
paths = ['Cargo.toml','src/frontend.rs','src/ir/func.rs','src/ir/module.rs','src/backend/mod.rs','src/lib.rs','src/passes/merge_blocks.rs']

def patch(name, edits):
    diff = []
    for p, text in edits.items():
        a = (old/p).read_text()
        diff.extend(unified_diff(a.splitlines(True),text.splitlines(True),fromfile='a/'+p,tofile='b/'+p))
    dest = Path(name+'.patch')
    dest.write_text(''.join(diff))
    with TemporaryDirectory() as t:
        shutil.copytree(old, t, dirs_exist_ok=True)
        subprocess.run(['patch','--quiet','-p1','--fuzz=0'],input=dest.read_bytes(),cwd=t,check=True)
        for p in paths:
            assert (Path(t)/p).read_text() == edits.get(p,(old/p).read_text())
    print(dest, len(diff), 'lines, patch applied cleanly')

def feature(name): return (old/paths[0]).read_text().replace('[features]', '[features]\n'+name+' = []')

ext = {p:(new/p).read_text() for p in paths}
patch('instrumented',ext)
a = ext[paths[1]]
i = a.index("            // Compare the definitions reached")
j = a.index("            results.push(pred_value);",i)
patch('analysis-only', {paths[0]:feature('analysis'),paths[1]:a[:i]+a[j:], **{p:ext[p] for p in paths[2:4]}})
patch('resolve-inputs', {paths[0]:feature('resolve-inputs'),paths[1]:(old/paths[1]).read_text().replace(a[j:j+len("            results.push(pred_value);")],a[i:j]+"            results.push(pred_value);")})
patch('merge-blocks',{paths[-1]:ext[paths[-1]]})
assert ext[paths[-1]] == (Path('src/main')/paths[-1]).read_text()
