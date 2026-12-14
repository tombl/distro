# shellcheck shell=bash
if [[ $# -eq 0 || ! -f $1 ]]; then
  echo "usage: lowland-exec <executable> [args...]" >&2
  exit 2
fi

# Mount only the executable. A build directory can hold unrelated files,
# even when it is passed read-only. Keep the original basename for argv[0].
name=${1##*/}
share=$(mktemp -d)
readonly share name
trap 'rm -f -- "$share/$name"; rmdir -- "$share"' EXIT
install -m 0555 -- "$1" "$share/$name"
shift
node "${cli:?}" run -w /tmp -v "$share:/program:ro" "/program/$name" "$@"
