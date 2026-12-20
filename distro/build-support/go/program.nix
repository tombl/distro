{
  buildGoModule,
  busybox,
  lib,
  pkgs,
  vm-test,
}:

{
  pname,
  upstream,
  subPackages,
  vendorHash,
  guestTest,
}:

# Reuse the source and version metadata. Hash the complete module proxy
# separately because nixpkgs hashes a pruned vendor directory.
# Keep the host's build phases and runtime paths out of the guest packages.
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
  passthru.tests.guest = vm-test.installedTest {
    name = pname;
    cpus = 2;
    contents = [
      busybox
      finalAttrs.finalPackage
    ];
    init = pkgs.replaceVars ./guest-test.sh {
      inherit pname;
      inherit (finalAttrs) version;
      test = builtins.readFile guestTest;
    };
  };
})
