# CUTOVER: goes when Rust programs are recipes.
{
  pkgs,
  stdenv,
  src ? pkgs.fetchzip {
    url = "https://github.com/madler/zlib/releases/download/v1.3.1/zlib-1.3.1.tar.gz";
    hash = "sha256-acY8yFzIRYbrZ2CGODoxLnZuppsP6KZy19I9Yy77pfc=";
  },
}:

stdenv.mkDerivation {
  pname = "zlib";
  version = "1.3.1";
  inherit src;

  # zlib's hand-written configure is not autoconf; it rejects the --build/--host
  # flags nixpkgs adds for cross compilation.
  configurePlatforms = [ ];

  # Static-only target: no shared library, no PIC shims.
  dontDisableStatic = true;
  configureFlags = [ "--static" ];
}
