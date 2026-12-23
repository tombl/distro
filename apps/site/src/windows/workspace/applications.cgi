#!/bin/sh
set -eu
. /usr/share/lowland/desktop.sh

case "$REQUEST_METHOD" in
  GET)
    printf 'Content-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\n\r\n'
    for file in /usr/share/applications/*.desktop; do
      id=${file##*/}
      id=${id%.desktop}
      desktop_entry "$id" && [ "$hidden" = false ] || continue
      case "$name$icon" in *[[:cntrl:]]*) continue ;; esac
      printf '%s\t%s\t%s\n' "$id" "$name" "$icon"
    done ;;
  POST)
    IFS= read -r LOWLAND_DISPLAY
    IFS= read -r id
    IFS= read -r directory
    if ! desktop_entry "$id" || [ "$hidden" != false ]; then
      printf 'Status: 404 Not Found\r\nContent-Type: text/plain\r\n\r\nNo such application\n'
      exit
    fi
    export LOWLAND_DISPLAY HOME=/root
    cd "${directory:-$HOME}" 2>/dev/null || cd "$HOME"
    "$program" </dev/null >/dev/null 2>&1 &
    printf 'Content-Type: text/plain\r\n\r\nstarted\n' ;;
  *) printf 'Status: 405 Method Not Allowed\r\n\r\n' ;;
esac
