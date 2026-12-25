{ pkgs, stdenv }:

stdenv.mkDerivation {
  pname = "libudev-zero";
  inherit (pkgs.libudev-zero) version src;

  makeFlags = [ "PREFIX=" ];
  preBuild = ''
    makeFlagsArray+=("AR=$AR")
  '';
  buildFlags = [ "libudev.a" ];
  installTargets = [ "install-static" ];

  meta.hydraPlatforms = [ ];
}
