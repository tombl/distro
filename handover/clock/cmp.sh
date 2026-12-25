A=main; a=wasm+host-main b=wasm+host-new c=timer-thread+host-new d=clock-f64+host-usec
for m in perf work; do for e in chromium firefox webkit; do
 t="$e"; nix develop .#checks.x86_64-linux.browser-tests-check-$e -c timeout 900 node .amp/in/orb-backup/clock/e2e.mjs $e $m $a $b $c $d $d $c $b $a $b $a $d $c $c $d $a $b
done; nix develop .#checks.x86_64-linux.browser-tests-check-chromium -c timeout 900 node .amp/in/orb-backup/clock/e2e.mjs node $m $a $b $c $d $d $c $b $a $b $a $d $c $c $d $a $b; done
echo CMP DONE
