{ buildGoProgram, buildPackages }:

buildGoProgram {
  pname = "yq";
  upstream = buildPackages.yq-go;
  subPackages = [ "." ];
  vendorHash = "sha256-N8K3X4cgtv0hNwgQ/mppkFg4yeBggCqijaewiKVtqJM=";
  guestTest = ./guest-test.sh;
}
