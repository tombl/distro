# The kernel of a distro checkout with its final .config kept, as a release or debug build.
{ tree, debug }:
let scope = (builtins.getFlake "git+file://${tree}").legacyPackages.x86_64-linux;
in (scope.linux.override { inherit debug; }).overrideAttrs { postBuild = "cp .config $out/config"; }
