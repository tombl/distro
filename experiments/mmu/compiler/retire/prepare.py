from pathlib import Path
import shutil
for name in ['ccloops','ccentry','ccnode512','ccnode0','ccnode16','ccnode','ccboth']:
 d=Path('models')/('t'+name[2:])
 if not d.exists():shutil.copytree('models/v4',d,symlinks=True)
 shutil.copyfile(Path('models')/name/'dist/mmu.js',d/'dist/mmu.js')
