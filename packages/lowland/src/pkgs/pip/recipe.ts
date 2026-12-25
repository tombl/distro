// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// It installs packages written in Python. There are no wheels for this
// platform, and Python can't load extension modules.
//
// Without a RECORD, pip refuses to replace itself with a release that doesn't
// have the patch.
export default /* @__PURE__ */ lib.pkg(({ python3 = pkgs.python3() }) => ({
  name: "pip",
  version: pin.version,
  description: "Installer for Python packages",
  // pip's own is the first. The rest are of the libraries it includes.
  license:
    "MIT AND Apache-2.0 AND BSD-2-Clause AND BSD-3-Clause AND ISC AND MPL-2.0 AND Python-2.0.1",
  src: lib.source(pin, { patches: [host(new URL("./patches/no-mmap.patch", import.meta.url))] }),
  buildDeps: [python3],
  runtimeDeps: [python3],
  build: `
    site="$out/usr/lib/python3.13/site-packages"
    info="$site/pip-${pin.version}.dist-info"
    mkdir -p "$out/usr/bin" "$info/licenses"
    cp -r src/pip "$site"
    python3 -m compileall -q -s "$out" -p / "$site/pip"
    cp PKG-INFO "$info/METADATA"
    cp LICENSE.txt AUTHORS.txt "$info/licenses"
    echo lowland > "$info/INSTALLER"
    printf '[console_scripts]\\npip = pip._internal.cli.main:cli\\n' > "$info/entry_points.txt"
    cat > "$out/usr/bin/pip" <<'EOF'
#!/usr/bin/python3
import sys
from pip._internal.cli.main import cli
sys.exit(cli())
EOF
    chmod 755 "$out/usr/bin/pip"
    ln -s pip "$out/usr/bin/pip3"
  `,
}));
