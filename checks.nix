{
  lib,
  pkgs,
  products,
  wasmpkgs,
}:

let
  # Follow only package sets that opt into recursion. Within a package's
  # checks, every leaf must be a derivation.
  collect =
    inChecks: path: value:
    let
      name = lib.concatStringsSep "-" path;
    in
    if lib.isDerivation value then
      if inChecks then
        [ (lib.nameValuePair name value) ]
      else
        collect true (path ++ [ "check" ]) (value.checks or { })
    else if builtins.isAttrs value && (inChecks || (value.recurseForDerivations or false)) then
      lib.concatMap (key: collect inChecks (path ++ [ key ]) value.${key}) (builtins.attrNames value)
    else if inChecks then
      throw "${name} is not a derivation"
    else
      [ ];

  checks = lib.concatMap (name: collect false [ name ] products.${name}) (
    builtins.attrNames products
  );
  names = map (check: check.name) checks;

  # Exercise the same API a downstream flake gets. A toolchain replacement
  # must reach discovered packages, and a new package must be available to
  # both callPackage and the image dependency resolver.
  custom = wasmpkgs.overrideScope (
    final: prev: {
      toolchains = prev.toolchains.overrideScope (
        _: tools: {
          musl = tools.musl.overrideAttrs (_: {
            version = "scope-check";
          });
        }
      );
      example = pkgs.runCommand "example" { } "mkdir -p $out/share/example";
      consumer = final.callPackage (
        {
          example,
          vm-test ? null,
        }:
        assert vm-test == null;
        pkgs.runCommand "consumer" {
          passthru.apk.depends = [ example.name ];
        } "mkdir -p $out/share/consumer"
      ) { };
    }
  );
  image = custom.mkImage {
    name = "scope-check";
    packages = [ custom.consumer ];
  };
in
assert lib.assertMsg (lib.allUnique names) "package check names collide";
builtins.listToAttrs checks
// {
  scope =
    assert custom.busybox.drvPath != wasmpkgs.busybox.drvPath;
    assert
      map (package: package.name) image.packages == [
        "consumer"
        "example"
      ];
    image;
}
