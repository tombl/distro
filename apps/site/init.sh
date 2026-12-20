#!/bin/busybox sh

PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
# The kernel starts init with TERM=linux and no HOME. The site terminal is
# xterm.js, and root's shell should start in its home rather than in /.
HOME=/root
TERM=xterm-256color
export PATH HOME TERM

# A name for the machine so the motd reads like a real host.
[ "$(hostname)" = "(none)" ] && hostname lowland

# Show the boot medium alongside the running kernel.
medium="live (temporary)"
if [ -e /etc/lowland-installed ]; then
  medium="local disk"
fi

kernel="$(uname -sr)"
arch="$(uname -m)"
cpus="$(grep -c '^processor' /proc/cpuinfo)"
uptime="$(awk '{ d=int($1/86400); h=int($1%86400/3600); m=int($1%3600/60); printf "%dd %dh %dm", d, h, m }' /proc/uptime)"
mem_total="$(awk '/MemTotal/ { printf "%.0f", $2/1024 }' /proc/meminfo)"
mem_avail="$(awk '/MemAvailable/ { printf "%.0f", $2/1024 }' /proc/meminfo)"

bold=$(printf '\033[1m')
label=$(printf '\033[1;34m')
reset=$(printf '\033[0m')

# Keep boot output visible until the shell is ready. The log is in dmesg.
printf '\033[H\033[2J'
printf '%-14s%s\n' '    .--.' "${bold}root@$(hostname)${reset}"
printf '%-14s%s\n' '   |o_o |' "${label}os${reset}      ${kernel} ${arch}"
printf '%-14s%s\n' '   |:_/ |' "${label}uptime${reset}   ${uptime}"
# shellcheck disable=SC1003 # the art line ends in a literal backslash
printf '%-14s%s\n' '  //   \ \' "${label}cpus${reset}     ${cpus}"
printf '%-14s%s\n' ' (|     | )' "${label}memory${reset}   $((mem_total - mem_avail)) MiB / ${mem_total} MiB"
printf '%-14s%s\n' "/'\\_   _/\`\\" "${label}boot${reset}     ${medium}"
printf '%-14s%s\n' '\___)=(___/' "${label}apk${reset}      add curl jq sqlite3"
echo

if [ -b /dev/vdb ] && grep -q ' /boot virtiofs ' /proc/mounts; then
  if [ -d /boot/.installing ]; then
    echo "Installation interrupted."
    echo "Run ${bold}install-lowland --retry${reset} to restart."
  else
    echo "Install to disk with ${bold}install-lowland${reset}."
  fi
  echo
elif [ ! -e /etc/lowland-installed ]; then
  case " $(cat /proc/cmdline) " in
  *" lowland.disk=busy "*) echo "Local disk in use in another tab." ;;
  *" lowland.disk=recovery "*) echo "Local disk offline." ;;
  *" lowland.disk=offline "*) echo "Existing disk kept offline." ;;
  *) echo "Local storage unavailable." ;;
  esac
  echo
fi

# The root filesystem is writable in both boot modes: an overlay when live,
# ext4 once installed.
[ -d "$HOME" ] || mkdir -m 700 "$HOME"
cd "$HOME" || cd /
exec setsid cttyhack sh
