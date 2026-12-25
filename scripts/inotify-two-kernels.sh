cd packages/lowland
for k in /nix/store/xka10brcv7bdmgkk8xrms0lz14nlrv2b-linux-0.0.0 /nix/store/qgi3prhpll1n1ym005g4gylb71xvlq8m-linux-0.0.0; do
  cp -f $k/vmlinux.wasm vmlinux.wasm; chmod +w vmlinux.wasm; echo "== $k"
  node --test --test-timeout=20000 --test-name-pattern='waiting watcher' src/guest/filesystem.test.ts 2>&1 | grep -E '✔|✖|SystemError|ℹ (pass|fail)|Error' | head -8
done
