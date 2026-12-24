{
  bridge-site,
  lowland,
  pkgs,
  opfsDiskWorker,
}:

pkgs.runCommand "site-assets" { } ''
  mkdir -p $out
  # The library loads vmlinux.wasm and agent.img relative to its modules, so
  # they sit beside dist inside the bundle.
  cp -rL ${lowland}/dist $out/dist
  cp -L ${lowland}/vmlinux.wasm $out/vmlinux.wasm
  cp -L ${lowland}/agent.img $out/agent.img
  cp ${bridge-site.client} $out/bridge-client.js
  cp ${opfsDiskWorker}/opfs-disk-worker.js $out/opfs-disk-worker.js
''
