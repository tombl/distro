#!/bin/bash
# Runs `code` with a view that records, and decodes each URL as the page does.
S=$(dirname "$(readlink -f "$0")")
export PATH=$S/bin:$PATH HOME=/tmp/codehome; mkdir -p $HOME
d="/tmp/a b/ü#?&+%41'\"x"; mkdir -p "$d/sub"; touch "$d/f+1.txt" "$d/g.txt" "$d/w.code-workspace"; cd "$d"
t() { : >/tmp/views; echo "\$ code $*"; timeout 40 /usr/bin/code "$@"; sleep .3; node -e '
for (const l of require("fs").readFileSync("/tmp/views","utf8").trim().split("\n")) { const q=new URL(l).searchParams; const o=Object.fromEntries(q);
 if(o.payload){o.payload=JSON.parse(o.payload).map(([k,v])=>[k,v.startsWith("vscode-remote:")?decodeURIComponent(new URL(v).pathname):v])} console.log("  ",JSON.stringify(o)) }'; }
t .; t; t sub; t f+1.txt; t --goto f+1.txt:3:2; t . g.txt; t --diff f+1.txt g.txt; t w.code-workspace; t g.txt f+1.txt; t --wait g.txt
