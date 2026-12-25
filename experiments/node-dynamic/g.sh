#!/bin/sh
# usage: g.sh [guest.mjs options] -- command. Runs it in a guest that shares ~/nodebuild/share.
here=$(dirname "$(readlink -f "$0")")
exec "$HOME/nodebuild/nodejs/bin/node" "$here/guest.mjs" --share "$HOME/nodebuild/share" --cwd "$HOME/nodebuild/share" "$@"
