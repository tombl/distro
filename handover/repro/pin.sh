#!/bin/bash
# usage: pin.sh <cpu list> <rounds> [node flags]: the original pair, with node pinned to these host cpus
c=$1; n=$2; shift 2
taskset -c $c ./ab.sh "original" $n "$@"
