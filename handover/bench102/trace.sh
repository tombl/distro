D=/home/user/workspace/repo/.amp/in/orb-backup/bench102; cd /home/user/workspace/repos/pin102
R=$(git -C ../linux-trace rev-parse HEAD); sed -i "s/rev = \"[0-9a-f]*\"/rev = \"$R\"/" distro/by-name/linux/package.nix
nix build .#linux -L --out-link result-trace > /tmp/ltrace.log 2>&1 || { grep "error:" /tmp/ltrace.log; echo DONE; exit 1; }
rm -f $D/vmlinux-trace.wasm /tmp/bench102.jsonl; cp --no-preserve=mode result-trace/vmlinux.wasm $D/vmlinux-trace.wasm; strings $D/vmlinux-trace.wasm | grep -m2 -E "LATE|SMP 20"
cd ../bench102; export IMAGE=/home/user/workspace/repos/bench-image BUILD=trace
nix develop .#checks.x86_64-linux.browser-tests-check-chromium -c node $D/run.mjs node ${1:-6} late; echo DONE
