# What the build and the tests use, from the toolchain with dlopen().
let
  distro = builtins.getFlake "github:tombl/distro/4eea57175246df8688847b5e88cde00ce676c2e9";
  wasm = distro.legacyPackages.x86_64-linux;
  pic = p: p.overrideAttrs (old: { env = (old.env or { }) // { NIX_CFLAGS_COMPILE = "-fPIC"; }; });
in
{
  inherit (wasm) sdk openssl zlib libcxx musl-loader;
  inherit (wasm.jsPackages) lowland;
  nodejs = distro.inputs.nixpkgs.legacyPackages.x86_64-linux.nodejs_26;
  openssl-pic = pic wasm.openssl;
  zlib-pic = pic wasm.zlib;
  # The guest's system: what a dynamic C++ program needs, and a shell.
  root = wasm.mkImage {
    name = "node-dynamic-root";
    packages = with wasm; [ busybox bash libcxx musl-loader ca-certificates ];
  };
}
