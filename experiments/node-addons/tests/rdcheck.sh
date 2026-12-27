#!/bin/sh
# rdcheck.sh: the built Rolldown binding against the official one's exports, then what they are for
cd /work; H="--share $PWD/hook=/hook --share $PWD/site2=/usr/lib/node --env NODE_OPTIONS=--require=/hook/ports.cjs"
(CPU=14-15 timeout 60 scripts/g.sh --cpus 2 --timeout 50 --share $PWD/t/off=/t --share $PWD/site2=/s -- node /t/keys.cjs /s/@rolldown/binding-linux-wasm32-musl/1.6.0/rolldown-binding.node > out/keys-rd-w.txt 2>&1) &
(CPU=16-19 timeout 110 scripts/g.sh --cpus 4 --timeout 100 --share $PWD/t/vite=/t $H -- sh /t/v.sh > out/vite-lto.log 2>&1) &
(CPU=12-13 timeout 110 scripts/g.sh --cpus 2 --offline --timeout 60 --share $PWD/t/vite=/v --share $PWD/t/off=/t $H -- sh /t/watch.sh > out/watch.log 2>&1) &
wait; diff out/keys-rd-x64.txt out/keys-rd-w.txt | head -20; wc -l < out/keys-rd-w.txt; cat out/vite-lto.log out/watch.log
