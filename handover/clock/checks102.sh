cd /home/user/workspace/repos/pin102
names=$(nix eval --json .#checks.x86_64-linux --apply builtins.attrNames 2>/dev/null | tr -d '[]"' | tr ',' '\n' | grep -E '^(basic-init-check|kselftests-check|ltp-check|lowland-check|runner-check|browser-tests-check-(chromium|firefox|webkit)|busybox-check|rust-smoke-check)')
for n in $names; do
  if nix build .#checks.x86_64-linux.$n --no-link -L > /tmp/c102-$n.log 2>&1; then echo "ok $n"; else echo "FAIL $n"; fi
done
echo CHECKS DONE
