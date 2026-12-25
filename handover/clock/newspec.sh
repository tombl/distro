cd /home/user/workspace/repos/forks
for e in chromium firefox webkit; do nix develop .#checks.x86_64-linux.browser-tests-check-$e -c pnpm --filter=@lowland/browser-tests test --project=$e --reporter=line --repeat-each=${1:-3} grow-while-forks-end.spec.js 2>&1 | grep -v "^warning\|^Pass\|^copying" | tail -15; done; echo NEWSPEC DONE
