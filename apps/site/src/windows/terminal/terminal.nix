{
  pkgs,
  stdenv,
  openssl,
  pico,
  view,
}:
let
  wslay = pkgs.fetchFromGitHub {
    owner = "tatsuhiro-t";
    repo = "wslay";
    rev = "release-1.1.1";
    hash = "sha256-xKQGZO5hNzMg+JYKeqOBsu73YO+ucBEOcNhG8iSNYvA=";
  };
in
stdenv.mkDerivation {
  pname = "terminal-server";
  version = "0.0.0";
  dontUnpack = true;
  buildInputs = [ openssl ];
  buildPhase = ''
    $CC -Os -Wall -ffile-prefix-map=${wslay}=wslay -ffile-prefix-map=${pico}=pico -I${view}/usr/include -I${pico} -I${wslay}/lib/includes -I${../lib} \
      -DWSLAY_VERSION='"1.1.1"' -DHAVE_ARPA_INET_H -DHAVE_NETINET_IN_H \
      ${./terminal.c} ${pico}/picohttpparser.c ${wslay}/lib/wslay_*.c -lcrypto -o terminal
  '';
  installPhase = ''
    install -Dm755 terminal $out/usr/bin/terminal
    install -Dm644 ${wslay}/COPYING $out/usr/share/terminal/LICENSE.wslay
    sed -n '1,25p' ${pico}/picohttpparser.c > $out/usr/share/terminal/LICENSE.pico
  '';
}
