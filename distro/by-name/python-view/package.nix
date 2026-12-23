{ stdenv }:
stdenv.mkDerivation {
  pname = "python-view";
  version = "0.0.0";
  passthru.apk.depends = [ "python3" ];
  dontUnpack = true;
  dontBuild = true;
  installPhase = ''
    install -Dm644 ${./lowland_view.py} $out/usr/lib/python3.13/site-packages/lowland_view.py
  '';
}
