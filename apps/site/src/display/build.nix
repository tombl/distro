{ pkgs }:
pkgs.runCommand "site-display" { } ''
  ${pkgs.esbuild}/bin/esbuild ${./display.ts} --format=esm --outfile=$out/display.js
  ${pkgs.esbuild}/bin/esbuild ${./host.ts} --format=esm --outfile=$out/host.js
''
