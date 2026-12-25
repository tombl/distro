cd /home/user/workspace/repos/linux-164
bash /home/user/workspace/repo/.amp/in/orb-backup/kernel-164.sh /home/user/src/kernels/after-new.wasm --enable UDMABUF
git diff origin/wasm...origin/gui/attach-imports | git apply -R && git diff --stat
bash /home/user/workspace/repo/.amp/in/orb-backup/kernel-164.sh /home/user/src/kernels/before-new.wasm --enable UDMABUF
git checkout -q -- drivers; echo PAIRDONE
