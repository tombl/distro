# A small subset of Desktop Entry. Exec is data, never shell input.
# A wrapper executable can handle arguments beyond one optional local path.
# Sourced by the workspace launcher and open. Both read the fields by name.
# shellcheck shell=sh disable=SC2034
desktop_entry() {
  case "$1" in
  '' | .* | *[!a-zA-Z0-9._-]*) return 1 ;;
  esac
  entry=/usr/share/applications/$1.desktop
  [ -f "$entry" ] || return 1
  name='' icon='' type='' program='' hidden=false accepts=false types='' section=''
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
    '[Desktop Entry]')
      section=main
      continue
      ;;
    '['*)
      section=other
      continue
      ;;
    esac
    [ "$section" = main ] || continue
    value=${line#*=}
    case "$line" in
    Type=*) type=$value ;;
    Name=*) name=$value ;;
    Icon=*) icon=$value ;;
    MimeType=*) types=$value ;;
    Exec=*) program=$value ;;
    NoDisplay=true) hidden=true ;;
    Hidden=true | Terminal=true | DBusActivatable=true | OnlyShowIn=* | NotShowIn=* | Path=*) return 1 ;;
    TryExec=*) command -v "$value" >/dev/null 2>&1 || return 1 ;;
    esac
  done <"$entry"
  [ "$type" = Application ] && [ -n "$name" ] || return 1
  case "$program" in
  *' %f' | *' %F')
    accepts=true
    program=${program% *}
    ;;
  esac
  case "$program" in
  '' | -* | *[!a-zA-Z0-9_./+-]*) return 1 ;;
  /*) ;;
  */*) return 1 ;;
  esac
  # Keep discovery in one process even on a guest with many packages.
  case "$program" in
  /*) [ -f "$program" ] && [ -x "$program" ] ;;
  *)
    for dir in /usr/local/bin /usr/bin /bin; do
      if [ -f "$dir/$program" ] && [ -x "$dir/$program" ]; then
        program=$dir/$program
        return 0
      fi
    done
    return 1
    ;;
  esac
}
