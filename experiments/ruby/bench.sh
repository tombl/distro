#!/bin/sh
# bench.sh: bench.rb on ruby.opt and ruby.spill in turn, twice. Run nothing else meanwhile.
# Each benchmark has a process of its own and no collector, because ruby.opt crashes when it collects.
# shellcheck disable=SC2016,SC2034
cd "$(dirname "$0")" || exit 1
for round in 1 2; do for ruby in ruby.opt ruby.spill; do
  CPUS=2 RUBY=$ruby node guest.ts 'for n in fib loop blocks strings arrays hashes regexps floats json exceptions; do
    ruby -e "GC.disable; load %q(/b.rb)" $n || echo "$n died"; done' /b.rb=bench.rb | sed "s/^/$ruby /"
done; done
