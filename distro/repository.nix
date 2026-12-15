{
  apk,
  bootFiles,
  callPackage,
  programs,
}:

let
  # The site's boot payload is also published for installed machines to
  # upgrade. Guest test fixtures and the private agent stay out of the index.
  repository = apk.mkRepository {
    name = "repository";
    description = "tombl site demo repository";
    packages = programs // {
      inherit bootFiles;
    };
  };
  apkChecks = callPackage ./apk/checks.nix { };
  imageChecks = callPackage ./image/checks.nix { };
in
repository
// {
  checks = {
    inherit (apkChecks)
      install
      publish
      store-references
      userland
      ;
    image-resolver = imageChecks.resolver;
    image-modes = imageChecks.modes;
  };
}
