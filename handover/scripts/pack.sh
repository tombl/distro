#!/bin/bash
# pack.sh: ~/workspace/bundle/lowland-vscode into the one commit of bundle/branch, with its README
set -e; cd ~/workspace/bundle; tar --sort=name --owner=0 --group=0 --numeric-owner --mtime=@0 -cf - lowland-vscode | zstd -T0 -12 -q -f -o lowland-vscode.tar.zst; ls -l lowland-vscode.tar.zst; du -sb lowland-vscode
cd branch; rm -f lowland-vscode.tar.zst.*; split -b 80000000 -d -a 1 ../lowland-vscode.tar.zst lowland-vscode.tar.zst.; git add -A; git commit -q --amend -m 'VS Code in Lowland with npm, and for Firefox, packed to run locally [skip ci]'; git log --format='%H %P|%an|%s'
