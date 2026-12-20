{ buildGoProgram, buildPackages }:

buildGoProgram {
  pname = "caddy";
  upstream = buildPackages.caddy;
  subPackages = [
    "cmd/caddy"
  ];
  vendorHash = "sha256-v6NreRRqGaOHqrG0IL7cyPh1JYNFT82GxI7wl+wP87Q=";
  guestTest = ./guest-test.sh;
}
