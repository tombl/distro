{ dir, programs }:
let w = (builtins.getFlake dir).legacyPackages.x86_64-linux; p = f: { source = builtins.path { path = programs + "/${f}"; name = f; }; mode = "0755"; };
in w.mkImage { name = "bench102"; packages = [ w.busybox w.sqlite3 w.python3 ];
  files = { "/bin/bench" = p "bench"; "/bin/noop" = p "noop"; "/bin/configure.sh" = p "configure.sh"; "/bin/test.sql" = p "test.sql"; "/bin/test.py" = p "test.py"; }; }
