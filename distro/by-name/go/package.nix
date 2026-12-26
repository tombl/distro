# The Go compiler and tools as guest programs, with the sources of the standard
# library. A native build of the same sources compiles them.
{ lib, pkgs }:

pkgs.stdenvNoCC.mkDerivation (_finalAttrs: {
  pname = "go";
  version = "1.28rc1";

  # Our port of Go to linux/wasm32, from the branch linux-wasm32/no-mmap.
  src = pkgs.fetchFromGitHub {
    owner = "tombl";
    repo = "go";
    rev = "44f5b87871016b8c635d6df3a9f112a26cf45dde";
    hash = "sha256-GTa63I13wyhEd6NYJxxb7FyVgWQCXK3Jws6wgUiYkCM=";
  };

  env = {
    # Go 1.28 needs Go 1.26 or newer to build it.
    GOROOT_BOOTSTRAP = "${pkgs.go_1_27}/share/go";
    CGO_ENABLED = "0";
    GOENV = "off";
    GOTOOLCHAIN = "local";
  };

  buildPhase = ''
    runHook preBuild
    export HOME=$TMPDIR GOCACHE=$TMPDIR/cache GOMAXPROCS=$NIX_BUILD_CORES
    (cd src && bash ./make.bash)

    # Go finds the rest of itself from where its program is.
    root=$out/usr/lib/go
    tools=$root/pkg/tool/linux_wasm32
    mkdir -p $root/bin $tools
    for tool in go gofmt asm buildid compile cover link pack test2json vet; do
      case $tool in
        go | gofmt) dir=$root/bin ;;
        *) dir=$tools ;;
      esac
      GOOS=linux GOARCH=wasm32 bin/go build -C src -trimpath -ldflags '-s -w -buildid=' \
        -o $dir/$tool cmd/$tool
    done
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    mkdir -p $out/usr/bin
    ln -s ../lib/go/bin/go ../lib/go/bin/gofmt $out/usr/bin/
    cp LICENSE VERSION $root/
    cp -r pkg/include $root/pkg/
    # A download would be for another system.
    sed 's/^GOTOOLCHAIN=auto$/GOTOOLCHAIN=local/' go.env > $root/go.env

    # What programs are built from: not the tools' own sources, the tests, or
    # the race detector.
    rm -r src/cmd
    find src -type d -name testdata -prune -exec rm -r {} +
    find src -type f \( -name '*_test.go' -o -name '*.syso' \) -delete
    cp -r src $root/
    runHook postInstall
  '';

  dontFixup = true;
  # The guest's own tools name nothing on the machine that built them.
  allowedReferences = [ ];

  meta = {
    description = "Go compiler, tools and standard library";
    homepage = "https://go.dev/";
    license = lib.licenses.bsd3;
    # What recipes start from, not a package to install.
    hydraPlatforms = [ ];
  };
})
