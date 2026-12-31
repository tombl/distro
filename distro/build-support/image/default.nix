# CUTOVER: goes when the kernel, the guest agent and their tests build from recipes.
{
  apk,
  lib,
  pkgs,
  scope,
}:

let
  mkFilesystem = import ./filesystem.nix { inherit pkgs; };
in
{
  name,
  packages,
  files ? { },
}:

let
  requested = map apk.mkPackageFrom packages;
  requestedByName = lib.groupBy (package: package.name) requested;

  # Two different payloads under one name would install whichever came first.
  # The same package listed twice is harmless.
  conflicts = lib.filterAttrs (
    _name: candidates: lib.length (lib.unique (map (package: package.drvPath) candidates)) > 1
  ) requestedByName;

  fromScope =
    dependent: dependency:
    let
      package = apk.mkPackageFrom scope.${dependency};
    in
    if !lib.isDerivation (scope.${dependency} or null) then
      throw "mkImage ${name}: ${dependent} depends on unknown package ${dependency}; add it to packages or to the scope"
    else if package.name != dependency then
      throw "mkImage ${name}: ${dependent} depends on ${dependency}, but the scope's ${dependency} is packaged as ${package.name}"
    else
      package;

  # The closure is keyed by package name, so a package reached twice is
  # visited once and cycles terminate. Requested packages are all in the start
  # set, so a dependency they satisfy adds nothing.
  closure = map (item: item.package) (
    builtins.genericClosure {
      startSet = map (package: {
        key = package.name;
        inherit package;
      }) requested;
      operator =
        item:
        map (dependency: {
          key = dependency;
          package = fromScope item.package.name dependency;
        }) item.package.depends;
    }
  );

  repository = apk.mkRepository {
    inherit name;
    packages = closure;
  };

  system = apk.mkSystem {
    inherit files repository;
    packages = requested;
  };
in
assert lib.assertMsg (packages != [ ]) "mkImage ${name} requires at least one package";
assert lib.assertMsg (conflicts == { })
  "mkImage ${name}: packages contains different packages with the same name: ${lib.concatStringsSep ", " (builtins.attrNames conflicts)}";
mkFilesystem { inherit name system; }
