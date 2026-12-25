{
  apk,
  # The site's publisher, exercised against a fixture repository.
  publisher,
  apk-tools-host,
  pkgs,
}:

let
  payload = pkgs.runCommand "apk-publish-test-payload" { } ''
    mkdir -p $out/share/apk-publish-test
    touch $out/share/apk-publish-test/payload
  '';
  repository = apk.mkRepository {
    name = "apk-publish-test";
    packages.apk-publish-test = apk.mkPackage {
      inherit payload;
      name = "apk-publish-test";
      version = "1-r0";
    };
  };
  storeReferences = pkgs.runCommand "apk-store-reference-check" { } ''
    mkdir -p clean bad
    printf '%s\n' guest-path > clean/path
    ${apk.checkStoreReferences}/bin/apk-check-store-references clean

    printf '%s\n' /nix/store/00000000000000000000000000000000-forbidden > bad/file
    ln -s /nix/store/11111111111111111111111111111111-forbidden bad/link
    if ${apk.checkStoreReferences}/bin/apk-check-store-references bad; then
      echo "store-reference checker accepted a contaminated payload" >&2
      exit 1
    fi
    touch $out
  '';
in
{
  publish =
    pkgs.runCommand "apk-publish-check"
      {
        nativeBuildInputs = [
          apk-tools-host
          pkgs.openssl
          pkgs.rclone
        ];
      }
      ''
        bash ${./publish-test.sh} ${publisher} ${repository}
        touch "$out"
      '';
  store-references = storeReferences;
}
