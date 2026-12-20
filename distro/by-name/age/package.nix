{ buildGoProgram, buildPackages }:

buildGoProgram {
  pname = "age";
  upstream = buildPackages.age;
  subPackages = [
    "cmd/age"
    "cmd/age-keygen"
  ];
  vendorHash = "sha256-3OEyS1pHodb34/oQgEoJ1LeQFbcU+FUkmeTH/IPLvBw=";
  guestTest = ./guest-test.sh;
}
