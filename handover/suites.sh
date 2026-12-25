# usage: suites.sh: every suite for the checked out branch, one after another; results in /tmp/suites.log
cd /home/user/workspace/repo
c=.#checks.x86_64-linux
run() { n=$1; shift; s=$(date +%s); "$@" > /tmp/suite-$n.log 2>&1; r=$?; echo "$n exit $r $(($(date +%s) - s)) s"; }
date -u; git log --oneline -1
run artifacts nix run .#artifacts || exit
run build nix develop -c pnpm -r build
strings packages/lowland/vmlinux.wasm | grep -m1 -o '#[0-9a-f]\{8\}'
run vm-kill-busy-4 sh .amp/in/orb-backup/repro/vm.sh killBusyDisk 4
run vm-busy-cpu-1 sh .amp/in/orb-backup/repro/vm.sh busyCpuDisk 1
run vm-busy-cpu-2 sh .amp/in/orb-backup/repro/vm.sh busyCpuDisk 2
for n in lowland-check-tests-integration runner-check-tests browser-tests-check-chromium browser-tests-check-firefox browser-tests-check-webkit $(grep -E '^(basic-init|kselftests|ltp)-check-' /tmp/checks-mine); do
  run $n nix build --no-link -L $c.$n
done
echo SUITES DONE; date -u
