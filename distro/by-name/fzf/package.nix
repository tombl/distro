{ buildGoProgram, buildPackages }:

buildGoProgram {
  pname = "fzf";
  upstream = buildPackages.fzf;
  subPackages = [ "." ];
  vendorHash = "sha256-aI1AtbJaxA2HmuokS8aj82poyUAmcXpwh+Kfb4rg9ZQ=";
  guestTest = ./guest-test.sh;
}
