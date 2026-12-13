# Select the same prepared sources as cmd/go in the fresh vendor trees
# buildGoModule creates for guest applications and their upstream tests.
# Leave explicit project replacements alone.
{ ports }:

''
  chmod -R u+w vendor
  while read -r marker module version replacement; do
    case "$marker $module" in
      "# golang.org/x/sys"|"# golang.org/x/net") ;;
      *) continue ;;
    esac
    if test -n "$replacement" || ! test -d "vendor/$module"; then
      continue
    fi
    sum=$(awk -v m="$module" -v v="$version" '$1 == m && $2 == v {print $3}' ${ports}/ports.txt)
    if test -z "$sum" || ! grep -Fqx "$module $version $sum" go.sum; then
      echo "No matching Lowland source for $module@$version in go.sum" >&2
      exit 1
    fi
    rm -r "vendor/$module"
    cp -r "${ports}/$module@$version/." "vendor/$module"
  done <vendor/modules.txt

  # go-isatty treats every wasm architecture as a browser-style sandbox.
  # linux/wasm has the ordinary Unix ioctl implementation instead.
  if test -f vendor/github.com/mattn/go-isatty/isatty_others.go; then
    sed -i \
      -e 's/|| wasm ||/|| (wasm \&\& !linux) ||/' \
      -e 's/|| wasm)/|| (wasm \&\& !linux))/' \
      -e 's/ tinygo wasm wasip1/ tinygo wasm,!linux wasip1/' \
      -e 's/ tinygo wasm$/ tinygo wasm,!linux/' \
      vendor/github.com/mattn/go-isatty/isatty_others.go
    grep -q 'wasm && !linux' vendor/github.com/mattn/go-isatty/isatty_others.go
  fi

  azure_runtime=vendor/github.com/Azure/azure-sdk-for-go/sdk/azcore/runtime
  if test -f "$azure_runtime/transport_default_dialer_other.go"; then
    substituteInPlace "$azure_runtime/transport_default_dialer_other.go" \
      --replace-fail '//go:build !wasm' '//go:build !wasm || (linux && wasm)'
  fi

  bbolt_common=vendor/go.etcd.io/bbolt/internal/common
  if test -d "$bbolt_common"; then
    install -m644 ${./bbolt_wasm.go} "$bbolt_common/bolt_wasm.go"
  fi
''
