# Unpacks the whole LLVM archive into RAM on 2+ CPUs. The OOM killer picks gunzip once, then tar spins for ever.
# CONSOLE="loglevel=8" node experiments/llvm/run.ts --cpus 2 --timeout 60 --share shared=DIR --script THIS lib/index.ts stdenv
mkdir /tmp/unpack; echo go
tar -xf /shared/llvm.tar.gz -C /tmp/unpack && s=0 || s=$?
echo "tar exited $s"
