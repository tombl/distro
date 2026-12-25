#!/bin/sh
# SPDX-License-Identifier: MIT

# Runs parts of a program's suite, in a guest and natively alike:
#
#   run.sh PROGRAM PART...
#
# It prints a line for each test, "@ PASS|FAIL|SKIP|XFAIL|XPASS|ERROR name", and after one
# that didn't pass, lines with the end of its log, starting with "| ".

program=$1
shift
source=/out
limit=${LIMIT:-60}
scratch=/tmp/$$
mkdir "$scratch"
export TMPDIR="$scratch" HOME="$scratch"
trap 'chmod -R u+rwx "$scratch" 2>/dev/null; rm -rf "$scratch"' EXIT

log() {
  tail -n "${LINES_KEPT:-60}" "$1" | tr -cd '\11\12\40-\176' | cut -c1-300 | sed 's/^/| /'
  echo
}

# Automake's test driver leaves each result in a .trs file.
automake() {
  directory=$1
  make -k -C "$source/$directory" check-TESTS TESTS="$parts" TEST_SUITE_LOG="suite-$$.log" \
    check_PROGRAMS= VERBOSE= >"$scratch/make" 2>&1
  for test in $parts; do
    base=$source/$directory/$test
    case $base in *.sh | *.pl | *.xpl) base=${base%.*} ;; esac
    result=$(sed -n 's/^:test-result: \([A-Z]*\).*/\1/p' "$base.trs" 2>/dev/null | head -n 1)
    echo "@ ${result:-ERROR} $test"
    if [ "$result" != PASS ]; then
      if [ -r "$base.log" ]; then log "$base.log"; else log "$scratch/make"; fi
    fi
  done
}

parts=$*
case $program in
bash)
  cd $source/tests || exit
  export THIS_SH=$source/bash BUILD_DIR=$source BASH_TSTOUT="$scratch/out" PATH="$source/tests:$PATH"
  for part; do
    # Some use /dev/tty and job control.
    rm -f "$scratch/status"
    timeout -s KILL "$limit" script -q -c "sh $part >$scratch/log 2>&1; echo \$? >$scratch/status" \
      /dev/null </dev/null >/dev/null 2>&1
    status=$(cat "$scratch/status" 2>/dev/null || echo 137)
    # A test that differs prints what "diff" does, and others print advice.
    if [ "$status" -gt 128 ]; then
      echo "@ ERROR $part"
      echo "| timed out"
    elif grep -q '^[<>] ' "$scratch/log"; then
      echo "@ FAIL $part"
    else
      echo "@ PASS $part"
      continue
    fi
    LINES_KEPT=200 log "$scratch/log"
  done
  ;;
busybox)
  # runtest writes beside the program.
  cp -r $source/testsuite "$scratch"
  ln -s $source/busybox $source/.config "$scratch"
  cd "$scratch/testsuite" || exit
  for part; do
    timeout -s KILL "$limit" ./runtest -v "$part" </dev/null >"$scratch/log" 2>&1
    [ $? -ne 137 ] || echo "FAIL: timed out" >>"$scratch/log"
    tr -cd '\11\12\40-\176' <"$scratch/log" | cut -c1-300 | awk -v part="$part" '
      /^(PASS|FAIL|SKIPPED|UNTESTED): / {
        result = $1; sub(/:$/, "", result); sub(/^[A-Z]*: /, "")
        if (result == "SKIPPED" || result == "UNTESTED") result = "SKIP"
        # In a new-style test the log comes first, and then the result.
        print "@ " result " " part ": " $0
        if (result == "FAIL") printf "%s", kept
        kept = ""
        ran = 1
        next
      }
      { kept = kept "| " $0 "\n" }
      # Such as when each test needs an option that is off.
      END { if (!ran) print "@ SKIP " part ": no test ran"; printf "%s", kept }'
  done
  ;;
findutils)
  parts=
  mkdir "$scratch/xargs"
  cd "$scratch/xargs" || exit
  for part; do
    case $part in *.exp) ;; *)
      parts="$parts $part"
      continue
      ;;
    esac
    if timeout -s KILL "$limit" sh /xargs.sh "$source/$part" </dev/null >"$scratch/log" 2>&1; then
      echo "@ PASS $part"
    else
      echo "@ FAIL $part"
      log "$scratch/log"
    fi
  done
  [ -z "$parts" ] || automake .
  ;;
coreutils | sed) automake . ;;
diffutils | grep) automake tests ;;
gawk)
  cd $source/test || exit
  for part; do
    rm -f "_$part"
    timeout -s KILL "$limit" make "$part" AWKPROG=../gawk </dev/null >"$scratch/log" 2>&1
    status=$?
    if [ $status -gt 128 ]; then
      echo "@ ERROR $part"
    elif [ $status -ne 0 ] || [ -e "_$part" ]; then
      echo "@ FAIL $part"
    else
      echo "@ PASS $part"
      continue
    fi
    if [ -e "$part.ok" ] && [ -e "_$part" ]; then diff -u "$part.ok" "_$part" >>"$scratch/log" 2>&1; fi
    log "$scratch/log"
  done
  ;;
git)
  # The tests write beside themselves unless told otherwise.
  export TEST_OUTPUT_DIRECTORY="$scratch" TEST_NO_MALLOC_CHECK=1
  cd $source/t || exit
  for part; do
    timeout -s KILL "$limit" sh "./$part.sh" -v </dev/null >"$scratch/log" 2>&1
    [ $? -ne 137 ] || echo "not ok - timed out" >>"$scratch/log"
    tr -cd '\11\12\40-\176' <"$scratch/log" | cut -c1-300 | awk -v part="$part" '
      function report(result, text) {
        ran = 1
        print "@ " result " " part ": " text
      }
      # The output of a test comes first, and then its result.
      /^(not )?ok [0-9]+ (-|# skip) / || /^not ok - timed out/ {
        result = /^ok/ ? "PASS" : "FAIL"
        # "ok 3 # skip name (missing PREREQUISITE)"
        if (/^ok [0-9]+ # skip /) {
          result = "SKIP"
          sub(/# skip /, "- ")
          sub(/ \([^()]*\)$/, "")
        }
        if (/ # TODO known breakage$/) result = result == "PASS" ? "XPASS" : "XFAIL"
        if (/ # TODO known breakage vanished$/) result = "XPASS"
        sub(/^(not )?ok /, ""); sub(/ # TODO known breakage.*/, "")
        report(result, $0)
        if (result == "FAIL") for (i = lines > 60 ? lines - 60 : 0; i < lines; i++) print "| " kept[i]
        lines = 0
        next
      }
      /^1\.\.0 # SKIP/ { report("SKIP", "all") }
      /^(FATAL|error): / && !ran { fatal = 1 }
      { kept[lines++] = $0 }
      END {
        if (!ran) report("ERROR", "no test ran")
        if (!ran || fatal) for (i = lines > 60 ? lines - 60 : 0; i < lines; i++) print "| " kept[i]
      }'
    chmod -R u+rwx "$scratch"/trash* 2>/dev/null
    rm -rf "$scratch"/trash*
  done
  ;;
jq)
  # shtest runs "script -qec", and BusyBox does not know -e.
  mkdir "$scratch/bin"
  printf "#!/bin/sh\noption=\$1; shift\nexec %s \$(echo \$option | tr -d e) \"\$@\"\n" \
    "$(command -v script)" >"$scratch/bin/script"
  chmod +x "$scratch/bin/script"
  PATH="$scratch/bin:$PATH"
  cd $source || exit
  for part; do
    timeout -s KILL "$limit" "tests/$part" </dev/null >"$scratch/log" 2>&1
    status=$?
    if [ $status -eq 0 ]; then echo "@ PASS $part"; else echo "@ FAIL $part"; fi
    # Each case of these is a test of its own.
    log "$scratch/log"
  done
  ;;
make)
  # It writes where it runs.
  cp -r $source/tests "$scratch"
  cd "$scratch/tests" || exit
  for part; do
    timeout -s KILL "$limit" perl ./run_make_tests.pl -srcdir $source -make $source/make "$part" \
      </dev/null >"$scratch/log" 2>&1
    # "features/archives ..... ok     (9 passed)", "FAILED (3/4 passed)" or "N/A"
    awk -v part="$part" '
      index($0, part " ") == 1 {
        result = / ok /  ? "PASS" : / N\/A/ ? "SKIP" : "FAIL"
        passed = $0; sub(/.*\(/, "(", passed)
        found = 1
        print "@ " result " " part
        if (result != "PASS") print "| " passed
      }
      END { if (!found) print "@ ERROR " part }' "$scratch/log"
    if ! grep -q "^$part .* ok " "$scratch/log"; then
      cat "$scratch/log" work/"$part".diff* >"$scratch/all" 2>/dev/null
      log "$scratch/all"
    fi
  done
  ;;
tar)
  # The suite finds the program from where it runs, and writes there. It tests
  # whichever tar comes first in the PATH if that fails.
  cp -r $source/tests "$scratch"
  ln -s $source/src $source/build-aux "$scratch"
  cd "$scratch/tests" || exit
  # shellcheck disable=SC1091 # the build makes them
  (. ./atconfig && . ./atlocal && tar --version | grep -q "^tar (GNU tar) 1") || exit
  # shellcheck disable=SC2086 # split the parts
  sh ./testsuite $parts </dev/null >"$scratch/log" 2>&1
  sed -n 's/^ *\([0-9][0-9]*\): \(.*[^ ]\)  *\(ok\|skipped\|FAILED\|expected failure\|UNEXPECTED PASS\)\( (.*)\)\{0,1\}$/\1	\3	\2/p' \
    "$scratch/log" >"$scratch/results"
  for part; do
    line=$(grep "^$part	" "$scratch/results")
    name=${line##*	}
    case $line in
    *"	ok	"*)
      echo "@ PASS $part $name"
      continue
      ;;
    *"	skipped	"*) echo "@ SKIP $part $name" ;;
    *"	FAILED	"*) echo "@ FAIL $part $name" ;;
    *"	expected failure	"*) echo "@ XFAIL $part $name" ;;
    *) echo "@ ERROR $part" ;;
    esac
    found=$scratch/tests/testsuite.dir/$(printf %03d "$part")/testsuite.log
    if [ -r "$found" ]; then log "$found"; else log "$scratch/log"; fi
  done
  ;;
esac
