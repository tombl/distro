#!/usr/bin/env bash
# Rebuilds lld and what the wasm lit tests need.
cd /home/user/workspace/repo
exec .amp/in/orb-backup/llvm-shell.sh .amp/in/orb-backup/build-lld.sh /home/user/workspace/repos/llvm-project /home/user/lld-build lld llvm-mc llc FileCheck not obj2yaml yaml2obj llvm-readobj llvm-objdump llvm-ar llvm-nm llvm-as llvm-objcopy opt split-file count llvm-dwarfdump llvm-profdata llvm-config llvm-bcanalyzer llvm-dis llvm-lto llvm-lto2 llvm-readelf llvm-symbolizer llvm-strip llvm-cvtres llvm-lib llvm-pdbutil llvm-otool llvm-cov llvm-rc llvm-ml llvm-cgdata llvm-dwp
