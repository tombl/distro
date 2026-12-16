#!/bin/busybox sh

PATH=/bin:/sbin:/usr/bin:/usr/sbin
# The kernel starts init with TERM=linux and no HOME. The site terminal is
# xterm.js, and root's shell should start in its home rather than in /.
HOME=/root
TERM=xterm-256color
export PATH HOME TERM

# A name for the machine so the motd reads like a real host.
[ "$(hostname)" = "(none)" ] && hostname lowland

# A neofetch-style motd for the live browser machine.
kernel="$(uname -sr)"
arch="$(uname -m)"
cpus="$(grep -c '^processor' /proc/cpuinfo)"
uptime="$(awk '{ d=int($1/86400); h=int($1%86400/3600); m=int($1%3600/60); printf "%dd %dh %dm", d, h, m }' /proc/uptime)"
mem_total="$(awk '/MemTotal/ { printf "%.0f", $2/1024 }' /proc/meminfo)"
mem_avail="$(awk '/MemAvailable/ { printf "%.0f", $2/1024 }' /proc/meminfo)"

bold=$(printf '\033[1m')
label=$(printf '\033[1;34m')
reset=$(printf '\033[0m')

printf '%-14s%s\n' '    .--.' "${bold}root@$(hostname)${reset}"
printf '%-14s%s\n' '   |o_o |' "${label}os${reset}      ${kernel} ${arch}"
printf '%-14s%s\n' '   |:_/ |' "${label}uptime${reset}   ${uptime}"
# shellcheck disable=SC1003 # the art line ends in a literal backslash
printf '%-14s%s\n' '  //   \ \' "${label}cpus${reset}     ${cpus}"
printf '%-14s%s\n' ' (|     | )' "${label}memory${reset}   $((mem_total - mem_avail)) MiB / ${mem_total} MiB"
printf '%-14s%s\n' "/'\\_   _/\`\\" "${label}shell${reset}    sh"
printf '%-14s%s\n' '\___)=(___/' "${label}apk${reset}      add curl jq sqlite3, and more"
echo

if [ ! -e /etc/lowland-installed ] && grep -qw 'lowland.install=1' /proc/cmdline; then
  echo "Run ${bold}install-lowland${reset} to install this machine locally."
  echo
fi

# The root filesystem is writable in both boot modes: an overlay when live,
# ext4 once installed.
[ -d "$HOME" ] || mkdir -m 700 "$HOME"
cd "$HOME" || cd /
exec setsid cttyhack sh
