#!/bin/sh
# usage: run-build.sh static|nopic|dynamic. Builds in a unit of its own; logs to /tmp/build-*.
sudo systemctl reset-failed nodebuild-$1 2>/dev/null
sudo rm -f /tmp/build-$1.log /tmp/build-$1.err
exec sudo systemd-run --unit=nodebuild-$1 --uid=$(id -u) --setenv=HOME=$HOME --setenv=PATH="$PATH" \
  --working-directory=$HOME/nodebuild -p StandardOutput=file:/tmp/build-$1.log \
  -p StandardError=file:/tmp/build-$1.err "$(dirname "$(readlink -f "$0")")/build-node.sh" $1
