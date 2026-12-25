cd /home/user/workspace/repos/forks
for n in $(nix eval --json .#checks.x86_64-linux --apply builtins.attrNames 2>/dev/null | tr -d '[]"' | tr ',' '\n' | grep -E '^(by-name|formatting|lowland-check|runner-check|basic-init-check-(clone|posix-spawn|proc-self-mem|remote-memory|malloc|user-memory|vfork)|busybox-check|bash-check|browser-tests-check-(chromium|firefox|webkit)$)'); do nix build .#checks.x86_64-linux.$n --no-link -L > /tmp/fc-$n.log 2>&1 && echo "ok $n" || echo "FAIL $n"; done
for i in 1 2 3 4 5 6 7 8; do nix build .#checks.x86_64-linux.browser-tests-check-webkit --rebuild --no-link -L > /tmp/fc-webkit-$i.log 2>&1 && echo "ok webkit again $i" || echo "FAIL webkit again $i"; done
echo CHECKS DONE
