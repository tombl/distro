{ buildGoProgram, buildPackages }:

buildGoProgram {
  pname = "shfmt";
  upstream = buildPackages.shfmt;
  subPackages = [
    "cmd/shfmt"
  ];
  vendorHash = "sha256-6zWmcKrKs0MjsRk+D95AkEH6QztoVYICwHrEuwN3dQA=";
  guestTest = ./guest-test.sh;
}
