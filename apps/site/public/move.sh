#!/bin/sh
# Moves a system installed before the workspace to it:
#
#   wget -O- http://low.land/move.sh | sh
#
# Packages used to install programs in /bin and /sbin. Now everything is in
# /usr, those directories are links, and the packages are at a new address. apk
# can't replace a directory with a link: it would remove /bin/sh, and the system
# would never start again. So this moves the files, and tells apk where they are.
# It can stop at any point: the system still starts, and this can run again.
set -eu

REPOSITORY=http://assets.low.land/apk/new/wasm32/Packages.adb

# Change nothing if the new packages can't be installed. An update or upgrade
# only warns about a repository that it can't reach or trust.
new="apk --repositories-file /dev/null --repository $REPOSITORY"
$new update
$new --simulate add filesystem >/dev/null
$new --simulate upgrade >/dev/null

# The new directories, on the filesystem that they will be swapped into.
work=/.move-to-usr
tools=/tmp/move-to-usr
rm -rf "$work" "$tools"
mkdir "$work"
programs='' libraries=''
for path in bin sbin usr/bin usr/sbin lib usr/lib; do
  [ -d "/$path" ] || mkdir -p "/$path"
  # An earlier run may have replaced some of them with links.
  [ -L "/$path" ] && continue
  case $path in
  *lib) libraries="$libraries $path" ;;
  *) programs="$programs $path" ;;
  esac
done

# The upgrade settles which package has a program. Only its owner can say what
# should happen to any other file whose name is taken.
taken() {
  for from; do
    find "/$from" ! -type d
  done | awk '
    NR == FNR && /^F:/ { dir = "/" substr($0, 3) }
    NR == FNR && /^R:/ { packaged[dir "/" substr($0, 3)] }
    NR != FNR && !($0 in packaged)
  ' /lib/apk/db/installed - | while read -r file; do
    for from; do
      case "$file" in "/$from/"*) name=${file#"/$from/"} ;; esac
    done
    for to; do
      if [ -e "/$to/$name" ] && ! [ "/$to/$name" -ef "$file" ]; then
        echo "  $file, because of /$to/$name"
      fi
    done
  done
}
# shellcheck disable=SC2086
taken=$(taken $libraries && taken $programs)
if [ -n "$taken" ]; then
  echo "Nothing has changed. Rename or remove these first:"
  echo "$taken"
  exit 1
fi

# BusyBox can't swap two paths in one step.
mkdir -p "$tools/etc/apk"
cp -r /etc/apk/keys "$tools/etc/apk"
$new --root "$tools" --initdb add coreutils

# Hard links take no space, and leave the originals alone. A link may lead to
# its own name in another of the directories, so it only counts if nothing else
# has that name.
collect() {
  to=$1
  shift
  mkdir -p "$work/$to"
  for from; do
    (cd "/$from" && find . -type f -exec "$tools/usr/bin/cp" -al --parents --update=none -t "$work/$to" {} +)
  done
  for from; do
    "$tools/usr/bin/cp" -al --update=none "/$from/." "$work/$to"
  done
  for from; do
    find "/$from" -type l | while read -r link; do
      name=${link#"/$from/"}
      for other; do
        [ "$other" != "$from" ] && [ -L "/$other/$name" ] || continue
        case "$(readlink "$link")" in
        *"/${name##*/}") ;;
        *) "$tools/usr/bin/cp" -al --remove-destination "$link" "$work/$to/$name" ;;
        esac
      done
    done
  done
}
# shellcheck disable=SC2086
collect usr/bin $programs
# shellcheck disable=SC2086
collect usr/lib $libraries
ln -s usr/bin "$work/bin"
ln -s usr/bin "$work/sbin"
ln -s usr/lib "$work/lib"
ln -s bin "$work/usr/sbin"

# What a link leads to is in place before the link.
for path in usr/bin usr/lib bin sbin lib usr/sbin; do
  "$tools/usr/bin/mv" --exchange -T "$work/$path" "/$path"
done
sed -i 's,^F:\(sbin\|usr/sbin\|bin\)\(/.*\)\?$,F:usr/bin\2,; s,^F:lib\(/.*\)\?$,F:usr/lib\1,' \
  /lib/apk/db/installed
rm -rf "$work" "$tools"

echo "$REPOSITORY" >/etc/apk/repositories
apk upgrade
sync
echo "Done. Reload the page to open the workspace."
