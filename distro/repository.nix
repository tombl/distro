{
  age,
  apk,
  bootFiles,
  apk-tools,
  basic-init,
  bash,
  bat,
  bottom,
  busybox,
  bzip2,
  ca-certificates,
  caddy,
  coreutils,
  curl,
  delta,
  diffutils,
  dropbear,
  dust,
  e2fsprogs,
  erofs-utils,
  eza,
  fd,
  file,
  findutils,
  fzf,
  gawk,
  git,
  grep,
  hyperfine,
  jq,
  less,
  lua,
  make,
  ncurses,
  nushell,
  openssl,
  patch,
  python,
  quickjs,
  readline,
  restic,
  ripgrep,
  sed,
  shfmt,
  socat,
  sqlite3,
  tar,
  util-linux,
  uutils,
  vim,
  xz,
  yq,
  zlib,
  zoxide,
  zstd,
}:

# The published repository: the set of derivations the runtime package manager
# serves. Membership is the aports equivalent of a repository directory; each
# derivation carries its optional APK metadata as passthru.apk. Only packages a
# user may install belong here. Internal guest programs (the guest agent, test
# suites, smoke tests) reach their images as derivations through mkImage.
# bootFiles is the site's lowland-boot payload, published so installed
# machines upgrade it with `apk upgrade`.
apk.mkRepository {
  name = "repository";
  description = "tombl site demo repository";
  packages = {
    inherit
      age
      apk-tools
      basic-init
      bash
      bat
      bottom
      bootFiles
      busybox
      bzip2
      ca-certificates
      caddy
      coreutils
      curl
      delta
      diffutils
      dropbear
      dust
      e2fsprogs
      erofs-utils
      eza
      fd
      file
      findutils
      fzf
      gawk
      git
      grep
      hyperfine
      jq
      less
      lua
      make
      ncurses
      nushell
      openssl
      patch
      python
      quickjs
      readline
      restic
      ripgrep
      sed
      shfmt
      socat
      sqlite3
      tar
      util-linux
      uutils
      vim
      xz
      yq
      zlib
      zoxide
      zstd
      ;
  };
}
