# What ../bootstrap doesn't need: the Nix SDK, the porting template and Rust, with
# what they use.
{
  pkgs,
  debug ? false,
}:

let
  inherit (pkgs) lib;

  # Every by-name/<name>/package.nix is the attribute <name>, called with the
  # scope and no other arguments. A package directory holds everything only it
  # uses and refers to nothing outside itself; the by-name check enforces that.
  byName = lib.mapAttrs (name: _: ./by-name + "/${name}/package.nix") (
    lib.filterAttrs (_: type: type == "directory") (builtins.readDir ./by-name)
  );
in

(import ../bootstrap { inherit pkgs debug; }).overrideScope (
  self: bootstrap:
  let
    inherit (self) callPackage;
    # Repository indexing and system installation stay internal. Expose the
    # same package conversion to embedders and the image builder below.
    apk = callPackage ./build-support/apk {
      tools = self.apk-tools-host;
    };

    packages = lib.mapAttrs (_: file: callPackage file { }) byName;

    # Everything that is not a package: the functions packages call and the
    # npm package, built from this repository's own source.
    scope = {
      # The host's apk-tools, on the guest package's source, so the indexes and
      # images built here are exactly what the guest's apk reads.
      apk-tools-src = self.apk-tools.src;
      apk-tools-host = pkgs.apk-tools.overrideAttrs (_old: {
        version = "3.0.5";
        src = self.apk-tools-src;
      });

      # Early platform tests boot without the guest agent so a broken SDK
      # cannot hide whether the kernel and libc reached userspace correctly.
      vm-test = callPackage ./build-support/vm-test { inherit (self.jsPackages) lowland; };

      # Convert a staged guest installation to an unsigned APK. The output
      # directory contains one file, named by the derivation's filename
      # attribute.
      mkApk = apk.packageFrom;

      # The image constructor; see build-support/image/default.nix for its
      # arguments. It resolves package dependencies by name against this
      # (final) scope.
      mkImage = callPackage ./build-support/image {
        inherit apk;
        scope = self;
      };

      # The flake's `packaging-*` checks, of the two functions above.
      packaging-tests = {
        inherit (callPackage ./build-support/apk/tests { inherit apk; }) store-references;
        inherit (callPackage ./build-support/image/tests { }) resolver modes;
      };

      rustPlatform = callPackage ./build-support/rust { };
      fetchCrateSource = import ./build-support/rust/fetch-crate-source.nix { inherit pkgs; };

      node-workspace = callPackage ./build-support/node/workspace.nix { };
      playwright = callPackage ./build-support/node/playwright.nix { };

      # The npm namespace: packages/<name>, built from this repository's own
      # source. Recipes here see these names first, then the scope.
      jsPackages = lib.makeScope self.newScope (js: {
        # The lowland npm package, its parts, and the assets it ships.
        lowland = js.callPackage ../packages/lowland/package.nix { };
      });
    };

    # One name means one thing: a by-name directory is never redefined here.
    redefined = builtins.attrNames (
      builtins.intersectAttrs packages scope // builtins.intersectAttrs bootstrap (packages // scope)
    );
  in
  assert lib.assertMsg (
    redefined == [ ]
  ) "distro/default.nix redefines by-name packages: ${lib.concatStringsSep ", " redefined}";
  packages // scope
)
