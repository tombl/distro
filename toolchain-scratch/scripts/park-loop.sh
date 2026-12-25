#!/usr/bin/env bash
# Alternates the rust-smoke threads check between distro#658 and distro#588.
cd /home/user/workspace/repo
A=$(nix eval --raw "git+file://$PWD?rev=fe5becf6b00b17a8b7b1d43805682a6f510f93ff#checks.x86_64-linux.rust-smoke-check-threads.drvPath" 2>/dev/null)
B=$(nix eval --raw "git+file://$PWD?rev=131245c993ceb5489ba58f05f16fcbbdd72ab261#checks.x86_64-linux.rust-smoke-check-threads.drvPath" 2>/dev/null)
echo "658=$A 588=$B"
run(){ local out re=; nix path-info "$2^*" >/dev/null 2>&1 && re=--rebuild
 out=$(nix build --no-link -L $re "$2^*" 2>&1); local rc=$?
 echo "$1 rc=$rc $(grep -oE 'park_timeout\(100ms\) took .*' <<<"$out" | tail -1) $(grep -oE 'panicked at.*|error: .*' <<<"$out" | head -1 | cut -c1-120)"; }
for i in $(seq "${1:-40}"); do run 658 "$A"; run 588 "$B"; done; echo DONE
