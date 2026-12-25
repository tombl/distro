#!/bin/sh
# usage: run.sh, with ~/nodebuild as build-node.sh wants it
cd "$(dirname "$0")"; cc=$HOME/nodebuild/sdk/bin/clang; out=/tmp/static-pic-tls; mkdir -p $out
$cc -O2 main.c variable.c -o $out/plain
$cc -O2 -fPIE main.c variable.c -static -o $out/static-fPIE
$cc -O2 -fPIC main.c variable.c -static -o $out/static-fPIC
$cc -O2 -fPIC main.c variable.c -pie -rdynamic -o $out/dynamic-pie
$HOME/nodebuild/nodejs/bin/node ../../guest.mjs --share $out -- /bin/sh -c "for f in $out/*; do echo \"== \${f##*/}\"; \$f; done; true"
