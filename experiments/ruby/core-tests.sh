#!/bin/sh
# core-tests.sh OUT [OPTIONS...]: Ruby's own core tests, each file in a guest of its own, with logs in the directory OUT.
# --gc-stress collects at every allocation. FILES picks test files, JOBS the guests at once, LIMIT the seconds per file,
# ZONEINFO a tzdata share/zoneinfo directory. NATIVE=1 runs native Ruby instead, for compare.py.
# shellcheck disable=SC2010,SC2016,SC2034,SC2086
here=$(cd "$(dirname "$0")" && pwd)
export here WORK=${WORK:-$HOME/ruby-work} LIMIT=${LIMIT:-300}
mkdir -p "$1"
out=$(cd "$1" && pwd)
shift
export out opts="$*" zone=${ZONEINFO:+/usr/share/zoneinfo=$ZONEINFO}
cd "$WORK/tests" || exit 1
files=${FILES:-$(ls test/ruby/test_*.rb | grep -v 'yjit\|zjit\|rjit\|test_crash')}
# One FILE line, one TEST line per test, then the failures.
export report='
echo "FILE $f $c $(($(date +%s)-s))s $(grep -a "tests,.*assertions" $L | tail -1)"
grep -aE "#test_[^ ]+ = [0-9.]+ s = [.FES]" $L | sed -E "s/^\[[^]]*\] *//; s/^/TEST /; s/ = [0-9.]+ s = / /"
grep -aE -A14 "^ *[0-9]+\) (Failure|Error|Timeout)|\[BUG\]|cannot load such" $L | head -300
[ $c -lt 100 ] || tail -c 1500 $L'
if [ "$NATIVE" ]; then
  for f in $files; do
    n=$(basename "$f" .rb)
    L=$out/$n.raw
    s=$(date +%s)
    HOME=/tmp timeout -s KILL "$LIMIT" "$WORK/native-ruby" -Istubs -r"$PWD/tool/lib/_tmpdir" test/runner.rb -v \
      --ruby="$(readlink "$WORK/native-ruby")" $opts "$f" >"$L" 2>&1
    c=$?
    eval "$report" >"$out/$n.log"
    rm "$L"
  done
  exit
fi
# The tests left out make so many fibers, each with a thread, that the host runs out of memory.
echo $files | tr ' ' '\n' | xargs -P "${JOBS:-3}" -I{} sh -c '
f={}; timeout $((LIMIT + 30)) node "$here/guest.ts" "cd /src; f=$f; L=/tmp/log; s=\$(date +%s)
  timeout -s KILL $LIMIT ruby -I/src/stubs -r/src/tool/lib/_tmpdir test/runner.rb -v --ruby=/usr/bin/ruby \
    -n \"!/many_fibers|fiber_pool_stack/\" $opts \$f > \$L 2>&1
  c=\$?
$report" /src="$WORK/tests" $zone > "$out/$(basename $f .rb).log" 2>&1'
