# CUTOVER: goes when the last Nix job in CI does.
{ pkgs }:

pkgs.treefmt.withConfig {
  runtimeInputs = [
    # keep-sorted start
    pkgs.actionlint
    pkgs.deadnix
    pkgs.keep-sorted
    pkgs.nixfmt
    pkgs.oxfmt
    pkgs.oxlint
    pkgs.shellcheck
    pkgs.shfmt
    pkgs.statix
    # keep-sorted end
  ];

  settings = {
    on-unmatched = "info";
    tree-root-file = "flake.nix";

    formatter = {
      actionlint = {
        command = "actionlint";
        # The formatting check's copy of the tree has no .git, from which
        # actionlint would otherwise find its config.
        options = [
          "-config-file"
          ".github/actionlint.yaml"
        ];
        includes = [ ".github/workflows/*.yml" ];
      };
      deadnix = {
        command = "deadnix";
        options = [ "--edit" ];
        includes = [ "*.nix" ];
      };
      keep-sorted = {
        command = "keep-sorted";
        includes = [ "*" ];
      };
      nixfmt = {
        command = "nixfmt";
        includes = [ "*.nix" ];
      };
      oxfmt = {
        command = "oxfmt";
        includes = [
          "*.css"
          "*.html"
          "*.js"
          "*.json"
          "*.ts"
        ];
      };
      # Reads .oxlintrc.json, whose rules cover the library only.
      oxlint = {
        command = "oxlint";
        includes = [ "packages/lowland/*.ts" ];
      };
      shellcheck = {
        command = "shellcheck";
        includes = [ "*.sh" ];
      };
      shfmt = {
        command = "shfmt";
        options = [
          "-s"
          "-w"
          "-i"
          "2"
        ];
        includes = [ "*.sh" ];
      };
      statix = {
        command = "sh";
        options = [
          "-c"
          ''for file in "$@"; do statix fix "$file"; done''
          "--"
        ];
        includes = [ "*.nix" ];
      };
    };
  };
}
