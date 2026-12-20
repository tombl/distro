{ buildGoProgram, buildPackages }:

buildGoProgram {
  pname = "restic";
  upstream = buildPackages.restic;
  subPackages = [
    "cmd/restic"
  ];
  vendorHash = "sha256-1GYRyD4GCc+gSv8szSU0ND76abMT99bT3krcbg6Z1m4=";
  guestTest = ./guest-test.sh;
}
