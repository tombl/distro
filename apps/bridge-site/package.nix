{ pkgs }:

pkgs.runCommand "bridge-site" { passthru.client = ./client.js; } ''
  mkdir -p $out
  cp -r ${./public}/. $out/
''
