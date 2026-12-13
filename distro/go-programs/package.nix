{
  buildGoModule,
  busybox,
  go-compat,
  lib,
  pkgs,
  vm-test,
}:

let
  # Use the same sources, module hashes and release identifiers as nixpkgs.
  # Keep the host's build phases and runtime paths out of the guest packages.
  program =
    pname: upstream: subPackages:
    buildGoModule (finalAttrs: {
      inherit pname subPackages;
      inherit (upstream) version src;
      vendorHash = upstream.goModules.outputHash;
      tags = upstream.tags or [ ];
      ldflags = [
        "-s"
        "-w"
      ]
      ++ lib.filter (lib.hasPrefix "-X ") upstream.ldflags;
      postConfigure = go-compat.prepareVendor;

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
    "./cmd/age"
    "./cmd/age-keygen"
  ];
  caddy = program "caddy" pkgs.caddy [ "./cmd/caddy" ];
  fzf = program "fzf" pkgs.fzf [ "." ];
  restic = program "restic" pkgs.restic [ "./cmd/restic" ];
  yq = program "yq" pkgs.yq-go [ "." ];
}
