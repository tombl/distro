#!/bin/bash
# guest/sources.sh OUTPUT.tar: ziglua and the packages it names, for guest/trial.sh
set -e; out=$(realpath -m "${1:?output}"); d=$(mktemp -d); trap 'rm -rf "$d"' EXIT; cd "$d"
get() { mkdir -p "$1"; curl -fsSL "$2" | tar xz --strip-components=1 -C "$1"; }
get ziglua https://github.com/natecraddock/ziglua/archive/89b445c92113170c4ca2ff16b256cd24f300c743.tar.gz
get packages/N-V-__8AAEQ_FAAnte7Oq7KSLG9FZh_9mjvQimoekgYqkKSK https://www.lua.org/ftp/lua-5.4.9.tar.gz
get packages/translate_c-0.0.0-Q_BUWoROBwAyokT5SJSw4YIrwdLd1w53i-pEYwBDqXZt https://codeberg.org/ziglang/translate-c/archive/38d8339d9050eafe5dcf85b4fc9368576ca967e1.tar.gz
get packages/aro-0.0.0-JSD1QtuBNwCASyBtNF3pqTl_W3oAJQGEVyFAtrBSE_Pa https://codeberg.org/ziglang/arocc/archive/d0c8c4d9c55daa7ef6e40cf0f630a5b5e900989b.tar.gz
tar cf "$out" ziglua packages
