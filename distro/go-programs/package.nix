{
  buildGoModule,
  busybox,
  lib,
  pkgs,
  vm-test,
}:

let
  # Reuse the source and version metadata. Hash the complete module proxy
  # separately because nixpkgs hashes a pruned vendor directory.
  # Keep the host's build phases and runtime paths out of the guest packages.
  program =
    pname: upstream: subPackages: vendorHash:
    buildGoModule (finalAttrs: {
      inherit pname subPackages vendorHash;
      inherit (upstream) version src;
      tags = upstream.tags or [ ];
      ldflags = [
        "-s"
        "-w"
      ]
      ++ lib.filter (lib.hasPrefix "-X ") (upstream.ldflags or [ ]);
      patches = upstream.patches or [ ];

      meta = {
        inherit (upstream.meta) description homepage license;
      };
      passthru.checks.guest = vm-test.installedTest {
        name = pname;
        cpus = 2;
        contents = [
          busybox
          finalAttrs.finalPackage
        ];
        init = pkgs.replaceVars ./guest-test.sh {
          inherit pname;
          inherit (finalAttrs) version;
        };
      };
    });
in
{
  age = program "age" pkgs.age [
    "cmd/age"
    "cmd/age-keygen"
  ] "sha256-3OEyS1pHodb34/oQgEoJ1LeQFbcU+FUkmeTH/IPLvBw=";
  caddy = program "caddy" pkgs.caddy [
    "cmd/caddy"
  ] "sha256-v6NreRRqGaOHqrG0IL7cyPh1JYNFT82GxI7wl+wP87Q=";
  fzf = program "fzf" pkgs.fzf [ "." ] "sha256-aI1AtbJaxA2HmuokS8aj82poyUAmcXpwh+Kfb4rg9ZQ=";
  restic = program "restic" pkgs.restic [
    "cmd/restic"
  ] "sha256-1GYRyD4GCc+gSv8szSU0ND76abMT99bT3krcbg6Z1m4=";
  shfmt = program "shfmt" pkgs.shfmt [
    "cmd/shfmt"
  ] "sha256-6zWmcKrKs0MjsRk+D95AkEH6QztoVYICwHrEuwN3dQA=";
  yq = program "yq" pkgs.yq-go [ "." ] "sha256-N8K3X4cgtv0hNwgQ/mppkFg4yeBggCqijaewiKVtqJM=";
}
