{ pkgs }:

let
  inherit (pkgs) lib;
  pnpm = pkgs.pnpm_11;
  root = ../../..;

  # pnpm resolves the workspace from the lockfile and every importer's
  # manifest, so all of them take part even when only one package builds.
  manifests = lib.fileset.unions [
    (root + "/pnpm-lock.yaml")
    (root + "/pnpm-workspace.yaml")
    # patchedDependencies in pnpm-workspace.yaml are applied at install.
    (lib.fileset.maybeMissing (root + "/patches"))
    (lib.fileset.fileFilter (file: file.name == "package.json") root)
  ];
in
rec {
  inherit pnpm;

  # A workspace tree holding only the manifests plus the given paths, so a
  # package rebuilds (and everything downstream retests) only when its own
  # inputs change rather than on every commit. Packages keep their Nix recipe
  # beside their source; the recipe is not an input of the build it describes.
  source = sourceWhere (_: true);

  # The same without the tests that sit beside the code, which a build does
  # not read.
  sourceWithoutTests = sourceWhere (file: !file.hasExt "test.ts");

  sourceWhere =
    keep: paths:
    lib.fileset.toSource {
      inherit root;
      fileset = lib.fileset.unions (
        [ manifests ]
        ++ map (
          path: lib.fileset.fileFilter (file: !file.hasExt "nix" && keep file) (root + "/${path}")
        ) paths
      );
    };

  deps = pkgs.fetchPnpmDeps {
    pname = "distro-pnpm-deps";
    version = "0.0.0";
    src = lib.fileset.toSource {
      inherit root;
      fileset = manifests;
    };
    inherit pnpm;
    fetcherVersion = 4;
    hash = "sha256-yDm7snJvKecVPvhvOrU3plUZsEdrXUwGLhEzyubAN88=";
  };
}
