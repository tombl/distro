cd /home/user/workspace/repos/pin102
for n in basic-init-check-named-semaphore rust-smoke-check-spawn rust-smoke-check-threads; do nix build .#checks.x86_64-linux.$n --no-link -L > /tmp/r-$n.log 2>&1 && echo "ok $n $(nix path-info --derivation .#linux 2>/dev/null | cut -c12-43)" || echo "FAIL $n"; done; echo RERUN DONE
