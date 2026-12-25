#!/bin/sh
# SPDX-License-Identifier: MIT

# Lists what build.sh left in DIRECTORY for a suite: index.sh SUITE DIRECTORY
#
#   run <test> <program> <arguments>
#   compiled <test>
#   error <test>
#   | <the compiler's output>

set -eu
suite=$1
cd "$2"

(cd "compiled/$suite" && find . -type f | sed 's,^\./,compiled ,' | sort)
while read -r test program arguments; do
  if [ -f "bin/$suite/$program" ]; then
    echo "run $test $program $arguments"
  elif [ -f "errors/$suite/$program" ]; then
    echo "error $test"
    grep -e 'error:' -e 'undefined ' "errors/$suite/$program" | head -n 12 | sed 's/^/| /'
  fi
done <"tests/$suite"
# Tests that didn't compile are only listed for LTP, which has a list of its own.
[ "$suite" = ltp ] || (cd "errors/$suite" && find . -type f | sort | while read -r file; do
  echo "error ${file#./}"
  grep -e 'error:' -e 'undefined ' "$file" | head -n 12 | sed 's/^/| /'
done)
