# the new browser test in WebKit, with and without keep_memory for the page scanner
cd /home/user/workspace/repos/forks; F=packages/lowland/dist/machine/nonzero-pages.js; cp $F /tmp/nz.js
t() { nix develop .#checks.x86_64-linux.browser-tests-check-webkit -c pnpm --filter=@lowland/browser-tests test --project=webkit --reporter=line --repeat-each=$1 grow-while-forks-end.spec.js 2>&1 | grep -E "passed|failed|crash" | sort | uniq -c | head; }
echo with skipped; sed -i '/^ *keep_memory(source, instance);/d' $F; grep -c "keep_memory(" $F; echo without; t 6; cp /tmp/nz.js $F; echo KEEP DONE
