# full suites on fix/interrupt-user-mode, then the C cases on tests/interrupt-user-mode-new; log /tmp/final.log
cd /home/user/workspace/repo; c=.#checks.x86_64-linux
run() { n=$1; shift; s=$(date +%s); "$@" > /tmp/final-$n.log 2>&1; echo "$n exit $? $(($(date +%s) - s)) s"; }
date -u; git log --oneline -1
run artifacts nix run .#artifacts; run typecheck nix develop -c pnpm typecheck; run fmt nix fmt -- --ci
strings packages/lowland/vmlinux.wasm | grep -m1 -o '#[0-9a-f]\{8\}'
for n in browser-tests-check-chromium browser-tests-check-firefox browser-tests-check-webkit lowland-check-tests-integration runner-check-tests; do run $n nix build --no-link -L $c.$n; done
git checkout -q tests/interrupt-user-mode-new; git log --oneline -1
run build nix develop -c pnpm -r build
bash .amp/in/orb-backup/cases-browsers.sh
git checkout -q fix/interrupt-user-mode; date -u; echo FINAL DONE
