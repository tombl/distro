# mkImage: the one image constructor. Every root filesystem in this repository,
# from the site's live image to a single package's VM test, is an mkImage
# result. The APK machinery behind it is private: images name derivations, not
# repositories or package files.
#
#   mkImage {
#     name;              # store name; the output is "${name}.${format}"
#     packages ? [ ];   # guest derivations to install, e.g. [ busybox jq ]
#     files ? { };       # "/abs/path" = path | store path string
#                        #             | { source; mode ? null; }
#     links ? { };       # "/abs/path" = "symlink target"
#     format ? "erofs";  # "erofs" (immutable) or "ext4" (writable)
#     compression ? "deflate";  # EROFS only: "deflate", "lzma", or "none"
#     label ? null;      # filesystem label, at most 15 characters; none by default
#     size ? "256M";     # ext4 capacity; EROFS is always exactly its contents
#   }
#
# An image with just files and links needs no APK repository or database.
# Each package is converted to an APK from its passthru.apk metadata and
# installed by apk, so the image carries a real package database and a booted
# guest can upgrade or remove what the build installed. A package's
# passthru.apk.depends names other packages; mkImage resolves them
# transitively, first against `packages` (their names and `provides`) and then
# against the package scope by attribute name, so an image lists only what it
# wants and builds only that closure. Version constraints and `!name`
# conflicts are left to apk. Only `packages` are recorded in /etc/apk/world:
# dependencies stay removable once nothing needs them. Two different packages
# in `packages` cannot share a name. A downstream package can depend on
# another downstream package either by listing both in `packages` or by adding
# it to the scope with overrideScope.
#
# `files` and `links` are layered over the installed packages. Their paths
# must be absolute and normalized. A file source follows a symlink at its
# root and preserves symlinks inside directories. Use `links` for a symlink
# in the guest. A file mode is an octal string applied
# exactly, setuid, setgid, and sticky bits included; without one a file keeps
# its executable bit and gains owner write, as 0644 or 0755. A directory
# source onto an existing directory, such as /etc or /usr, merges its contents
# into it; its mode, if given, applies to the destination directory alone, and
# a merge otherwise keeps the existing directory's mode. Entries apply in path
# order, so a file inside a directory entry overrides what it copied. The
# image then gains the standard FHS mount points (with a sticky,
# world-writable /tmp) and is encoded with every file owned by root. EROFS
# images are bit-for-bit reproducible.
#
# EROFS images are compressed by default. "deflate" (level 9, 64 KiB
# clusters, tail packing) shrinks a typical image 2-3x for a modest read
# cost; "lzma" is about 14% smaller again but reads roughly twice as slowly;
# "none" stores files as-is. The guest kernel cannot read LZ4 images, so
# there is no "lz4". ext4 images are never compressed and ignore the option.
#
# The result is the image file itself. passthru carries `format`, `label`,
# and `packages`, the APKs of the installed closure.
{
  apk,
  lib,
  pkgs,
  scope,
}:

let
  mkFilesystem = import ./filesystem.nix {
    inherit lib pkgs;
    # The release in Nixpkgs corrupts the end of some files when it compresses.
    erofs-utils = pkgs.erofs-utils.overrideAttrs {
      inherit (scope.erofs-utils) src version;
    };
  };

  # A dependency atom may carry a version constraint (`name>=1.0`); the name
  # alone selects the package that satisfies it.
  dependencyName = atom: builtins.head (builtins.match "([^<>=~]+).*" atom);
in

{
  name,
  packages ? [ ],
  files ? { },
  links ? { },
  format ? "erofs",
  compression ? "deflate",
  label ? null,
  size ? "256M",
}:

let
  requested = map scope.mkApk packages;
  requestedByName = lib.groupBy (package: package.name) requested;

  # Two different payloads under one name would install whichever came first.
  # The same package listed twice is harmless.
  conflicts = lib.filterAttrs (
    _name: candidates: lib.length (lib.unique (map (package: package.drvPath) candidates)) > 1
  ) requestedByName;

  # Names the requested packages satisfy without the scope: their own names
  # and the virtual names they provide. apk checks provided versions.
  satisfied =
    lib.genAttrs (builtins.attrNames requestedByName) (_: true)
    // lib.listToAttrs (
      map (atom: lib.nameValuePair (dependencyName atom) true) (
        lib.concatMap (package: package.provides) requested
      )
    );

  fromScope =
    dependent: dependency:
    let
      package = scope.mkApk scope.${dependency};
    in
    if !lib.isDerivation (scope.${dependency} or null) then
      throw "mkImage ${name}: ${dependent} depends on unknown package ${dependency}; add it to packages or to the scope"
    else if package.name != dependency then
      throw "mkImage ${name}: ${dependent} depends on ${dependency}, but the scope's ${dependency} is packaged as ${package.name}"
    else
      package;

  # The closure is keyed by package name, so a package reached twice is
  # visited once and cycles terminate. Requested packages are all in the start
  # set, so a dependency they satisfy adds nothing. `!name` atoms forbid a
  # package rather than install one; they stay in the metadata for apk.
  closure = map (item: item.package) (
    builtins.genericClosure {
      startSet = map (package: {
        key = package.name;
        inherit package;
      }) requested;
      operator =
        item:
        map
          (dependency: {
            key = dependency;
            package = fromScope item.package.name dependency;
          })
          (
            builtins.filter (dependency: !(satisfied ? ${dependency})) (
              map dependencyName (builtins.filter (atom: !lib.hasPrefix "!" atom) item.package.depends)
            )
          );
    }
  );

  # A throwaway index holding exactly the closure: apk then solves and installs
  # the image the same way a booted guest installs from the published one.
  repository = apk.mkRepository {
    inherit name;
    packages = lib.listToAttrs (map (package: lib.nameValuePair package.name package) closure);
  };

  system = apk.mkSystem {
    inherit files links;
    repositories = lib.optional (packages != [ ]) repository;
    packages = requested;
  };
in
assert lib.assertMsg (
  packages != [ ] || files != { } || links != { }
) "mkImage ${name} requires at least one package, file or link";
assert lib.assertMsg (conflicts == { })
  "mkImage ${name}: packages contains different packages with the same name: ${lib.concatStringsSep ", " (builtins.attrNames conflicts)}";
mkFilesystem {
  inherit
    name
    system
    format
    compression
    label
    size
    ;
  passthru.packages = if packages == [ ] then [ ] else repository.packages;
}
