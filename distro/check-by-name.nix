# The rules that keep each by-name/<name>/ a unit that can be moved, reviewed,
# and later published on its own (nixpkgs' by-name rules, checked here the way
# nixpkgs-vet checks them there):
#
# - by-name/<name>/package.nix exists, and no Nix file in the directory refers
#   to a path outside it or to a <search path>. Its attribute is <name>.
# - One name resolves to one thing everywhere: no package builds its own
#   callPackage from a merged set. (default.nix refuses to redefine a by-name
#   name.)
# - Nothing in the scope is a `{ package; ... }` wrapper. Artifacts a package
#   owns are its passthru.
#
# Packages should take named arguments rather than `pkgs`. That is reported
# here, not enforced, until recipes name their build tools explicitly.
{
  lib,
  pkgs,
  wasmpkgs,
}:

let
  # In a tree of their own, so that a path outside a directory stands out.
  byName = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../bootstrap/by-name
      ./by-name
    ];
  };
  files =
    lib.concatMap
      (
        root:
        map (name: root + "/${name}/package.nix") (
          builtins.attrNames (lib.filterAttrs (_: type: type == "directory") (builtins.readDir root))
        )
      )
      [
        ../bootstrap/by-name
        ./by-name
      ];

  isWrapper =
    value:
    let
      result = builtins.tryEval (builtins.isAttrs value && !lib.isDerivation value && value ? package);
    in
    result.success && result.value;
  wrappers =
    lib.concatMap
      (
        { prefix, set }:
        map (name: prefix + name) (builtins.attrNames (lib.filterAttrs (_: isWrapper) set))
      )
      [
        {
          prefix = "";
          set = wasmpkgs;
        }
        {
          prefix = "jsPackages.";
          set = wasmpkgs.jsPackages;
        }
        {
          prefix = "apps.";
          set = wasmpkgs.apps;
        }
      ];

  takesPkgs = map (file: baseNameOf (dirOf file)) (
    builtins.filter (file: builtins.pathExists file && builtins.functionArgs (import file) ? pkgs) files
  );
in
pkgs.runCommand "by-name-check"
  {
    nativeBuildInputs = [ pkgs.nix ];
    inherit byName;
  }
  ''
    export NIX_STATE_DIR=$TMPDIR/state NIX_LOG_DIR=$TMPDIR/log NIX_CONF_DIR=$TMPDIR/conf
    status=0
    fail() {
      echo "$*" >&2
      status=1
    }

    for dir in "$byName"/*/by-name/*/; do
      dir=''${dir%/}
      name=''${dir##*/}
      [ -f "$dir/package.nix" ] || fail "by-name/$name has no package.nix"
      while IFS= read -r -d "" file; do
        file_name=by-name/''${file#"$byName"/}
        parsed=$(nix-instantiate --parse "$file") || {
          fail "$file_name does not parse"
          continue
        }
        # The parser resolves every path literal to an absolute path. Strings
        # cannot hold path literals, so blank them and what remains is code,
        # where a `/` starting a path is never `//` (attribute update).
        code=$(printf '%s' "$parsed" | sed -E 's/"([^"\\]|\\.)*"/""/g')
        while read -r path; do
          case $path in
          "$dir" | "$dir"/*) ;;
          *) fail "$file_name refers to ''${path/#$byName/by-name}, outside by-name/$name" ;;
          esac
        done < <(printf '%s' "$code" | grep -oE '(^|[^A-Za-z0-9._+/-])/[A-Za-z0-9._+-][A-Za-z0-9._+/-]*' | sed -E 's|^[^/]||')
        case $code in
        *__findFile*) fail "$file_name uses a <search path>" ;;
        esac
        for word in callPackageWith callPackagesWith newScope makeScope; do
          if grep -qw "$word" <<<"$code"; then
            fail "$file_name builds its own $word; take dependencies as arguments"
          fi
        done
      done < <(find "$dir" -name '*.nix' -print0)
    done

    ${lib.concatMapStrings (name: ''
      fail "${name} is a { package; ... } wrapper; make it the derivation, with what it owns as passthru"
    '') wrappers}
    ${lib.concatMapStrings (name: ''
      echo "warning: by-name/${name}/package.nix takes pkgs; name its build tools and libraries as arguments" >&2
    '') takesPkgs}

    if [ "$status" -ne 0 ]; then
      exit "$status"
    fi
    touch $out
  ''
