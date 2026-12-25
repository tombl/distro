from pathlib import Path
import shutil
for arm,source in [('basehot','../../models/rfields'),('loophot','strip'),('chunkhot','chunk')]:
 d=Path(arm)
 if not d.exists():shutil.copytree(source,d,symlinks=True)
 s=Path(source,'dist/worker.js').read_text()
 assert 'bytes.length>4000000' in s
 (d/'dist/worker.js').write_text(s.replace('bytes.length>4000000','bytes.length>2000000'))
 path=d/'node_modules'
 if path.is_symlink():path.unlink()
 path.symlink_to('../node_modules',target_is_directory=True)
