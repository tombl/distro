{ stdenv }:
stdenv.mkDerivation {
  pname = "view";
  version = "0.0.0";
  meta = {
    description = "Present a guest HTTP URL on a Lowland display";
    license = "MIT";
  };
  dontUnpack = true;
  buildPhase = "$CC -Wall -I${./.} -o view ${./view.c}";
  installPhase = ''
    install -Dm755 view $out/usr/bin/view
    install -Dm644 ${./view.h} $out/usr/include/lowland/view.h
  '';
}
