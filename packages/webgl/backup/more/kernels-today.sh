#!/bin/bash
# exact = wasm + #162 + #164; replies = exact + gui/udmabuf (and memfd); control = replies without #164
O=/home/user/workspace/repo/.amp/in/orb-backup/kernel-today.sh; K=/home/user/src/kernels
cd /home/user/workspace/repos/linux-today
bash $O $K/exact.wasm
git stash -q; git merge -q --no-edit origin/gui/udmabuf; git stash pop -q
bash $O $K/replies.wasm
git show 69373a6c2898 | git apply -R
bash $O $K/control.wasm
git show 69373a6c2898 | git apply
echo ALL DONE
