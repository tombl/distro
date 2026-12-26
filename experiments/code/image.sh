#!/usr/bin/env bash
# Puts the guest side of the experiment where the browser harness serves it:
#   pnpm --filter=lowland build && pnpm --filter=@lowland/windows-tests build
#   experiments/code/image.sh [VSCODE-TREE NODE-ROOT]
set -euo pipefail
cd "$(dirname "$0")/../.."
. experiments/code/nix.sh
out=experiments/windows/build/host/images
assets=packages/lowland/assets
web=apps/site/build/windows
guest=experiments/windows/guest
windows=apps/site/src/windows

install -Dm644 "$(build linux)/vmlinux.wasm" $assets/vmlinux.wasm
install -Dm644 "$(build agent)" $assets/agent.cpio

root=$(mktemp -d)
trap 'chmod -R u+w "$root"; rm -rf "$root"' EXIT
cp -a "$(build root)/." "$root"
chmod -R u+w "$root"
[ -z "${TESTS-}" ] || cp -a "$(build tests)/." "$root"
chmod -R u+w "$root"
[ -z "${TESTS-}" ] || install -Dt "$root/root" experiments/code/addons.cjs experiments/code/webview-worker.sh
# A project to work on.
mkdir -p "$root/root"
[ -z "${PROJECT-}" ] || cp -r "$PROJECT" "$root/root/project"
chmod -R u+w "$root"
rm -rf "$root"/{include,nix-support} "$root"/lib/*.a "$root"/usr/{include,lib/*.a}
mkdir -p "$root"/{dev,proc,sys,tmp,root,etc,srv} "$root"/usr/{bin,share/applications,share/lowland}

# The pages and scripts that packages.ts and images.ts install.
for app in edit files pick plot preview processes terminal; do
  cp -r "$web/$app" "$root/usr/share/$app"
  cp "$windows/$app"/*.desktop "$root/usr/share/applications/" 2>/dev/null || true
done
install -D "$windows/preview/launch" "$root/usr/lib/preview/launch"
install "$windows/preview/table" "$windows/workspace/workspace" "$root/usr/bin/"
install "$windows/open" "$root/usr/bin/xdg-open"
ln -s xdg-open "$root/usr/bin/open"
install -m644 "$windows/lib/desktop.sh" "$root/usr/share/lowland/"
cp -r "$web/www" "$root/www"
cp -r "$guest/www/." "$root/www"
cp -r "$web/workspace" "$root/www/workspace"
install -D "$windows/workspace/applications.cgi" "$root/www/cgi-bin/applications"
cp -r "$guest/README.md" "$guest/guide" "$root/root/"
install "$guest/init.sh" "$root/init"
install -m644 "$guest/profile" "$root/etc/profile"
printf '[color]\n  pager = false\n' >"$root/etc/gitconfig"
printf 'root:x:0:0:root:/root:/bin/sh\n' >"$root/etc/passwd"
printf 'root:x:0:\n' >"$root/etc/group"
ln -sf /proc/net/pnp "$root/etc/resolv.conf" # what the kernel's DHCP client got
printf '#!/bin/sh\nexec /usr/bin/workspace\n' >"$root/etc/session"
# The demo: a Terminal starts in the project and says what to try. VS Code's own terminals don't.
[ -z "${HINT-}" ] || printf '\nif [ "${TERM_PROGRAM-}" != vscode ]; then case $- in *i*) cd /root/project; cat <<"HINT"\n%s\nHINT\n;; esac; fi\n' "$HINT" >>"$root/etc/profile"
chmod 755 "$root/etc/session"

if [ $# = 2 ]; then
  code=packages/lowland/src/pkgs/code
  mkdir -p "$root/usr/lib"
  cp -r "$1" "$root/usr/lib/code"
  cp -r "$2/." "$root"
  # npm, from Node's own release.
  if [ -n "${NPM-}" ]; then
    cp -r "$NPM/." "$root"
    # Plain HTTP, like low.land's apk repository: the page makes it HTTPS.
    mkdir -p "$root/usr/etc"
    echo 'registry=http://registry.npmjs.org/' >"$root/usr/etc/npmrc"
  fi
  ln -sf /usr/bin/node "$root/usr/lib/code/node"
  install $code/code "$root/usr/bin/code"
  # Its AI features need Copilot's runtime, a Linux program that is left out.
  # One TypeScript server instead of two, the other of which only parses. In the
  # demo project Chrome counts 7209 MiB for the page instead of 7888, and a
  # file's first error shows after 5.2 s instead of 5.7 s. In a big project, a file's outline
  # may have to wait while the server is busy; that is not measured.
  mkdir -p "$root/root/.vscode-server-oss/data/User"
  cat >"$root/root/.vscode-server-oss/data/User/settings.json" <<'SETTINGS'
{
  "chat.disableAIFeatures": true,
  "terminal.integrated.gpuAcceleration": "off",
  "typescript.tsserver.useSyntaxServer": "never",
  "workbench.secondarySideBar.defaultVisibility": "hidden",
  "workbench.startupEditor": "none"
}
SETTINGS
  install $code/open "$root/usr/lib/code/open"
  install -m644 $code/land.low.Code.desktop "$root/usr/share/applications/"
fi

mkdir -p $out
rm -f $out/workspace.erofs
nix shell nixpkgs#erofs-utils -c mkfs.erofs -zdeflate --all-root -T1 --quiet $out/workspace.erofs "$root" 2>/dev/null
ls -la $out/workspace.erofs
