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
      --alias:lowland/browser/storage.js=${lowland}/dist/browser/storage.js \
      --alias:lowland/devices/block.js=${lowland}/dist/devices/block.js \
      --alias:lowland/virtio/remote.js=${lowland}/dist/virtio/remote.js \
      --outfile=$out/opfs-disk-worker.js
  '';
}
