{
  pkgs,
  stdenv,
  src ? pkgs.fetchzip {
    url = "https://github.com/jqlang/jq/releases/download/jq-1.7.1/jq-1.7.1.tar.gz";
    hash = "sha256-Ti1rQ7Va0oTE4Z0ouYfQS+yMNX3nFQtHfVkIYBHg3O4=";
  },
  vm-test,
  busybox,
}:

stdenv.mkDerivation (finalAttrs: {
  pname = "jq";
  version = "1.7.1";
  inherit src;
  # jq holds the whole document in memory: 4 to 5 times the size of typical
  # JSON, and 25 times the size of arrays of small numbers, which run out of
  # the platform default maximum at about 10 MB.
  maxMemory = 1024 * 1024 * 1024;

  configureFlags = [
    "--disable-shared"
    "--disable-docs"
    # No cross-built system oniguruma exists; build the bundled copy as a
    # sub-package so regex filters keep working.
    "--with-oniguruma=builtin"
  ];

  passthru.tests =
    let
      check =
        name: init:
        vm-test.installedTest {
          name = "jq-${name}";
          inherit init;
          contents = [
            finalAttrs.finalPackage
            busybox
          ];
        };
    in
    {
      filters = check "filters" ./filters-test.sh;
    };
})
