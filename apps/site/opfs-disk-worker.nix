{
  lowland,
  pkgs,
}:

pkgs.stdenvNoCC.mkDerivation {
  pname = "opfs-disk-worker";
  version = "0.0.0";
  dontUnpack = true;
  nativeBuildInputs = [ pkgs.esbuild ];

  installPhase = ''
    mkdir -p $out
    esbuild ${./opfs-disk-worker.js} \
      --bundle \
      --format=esm \
      --minify \
      --alias:lowland/devices/block.js=${lowland.machine}/dist/devices/block.js \
      --alias:lowland/devices/remote.js=${lowland.machine}/dist/devices/remote.js \
      --outfile=$out/opfs-disk-worker.js
  '';
}
