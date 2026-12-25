#!/bin/bash
# usage: ab.sh <case> <rounds> [node flags]: alternates the checkouts in $ROOTS (default: main repo), first one swapping each round
case=$1 n=$2; shift 2; read -ra roots <<< "${ROOTS:-main repo}"
for i in $(seq $n); do
  for k in $(seq 0 $((${#roots[@]}-1))); do r=${roots[$(((k+i)%${#roots[@]}))]}
    ROOT=/home/user/workspace/$r $(cat /tmp/node-path) "$@" node.mjs "$case" | tr '|' '\n' | grep -o 'all.*' | sed "s/^/$r /"
  done; done
