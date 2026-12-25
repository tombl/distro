// SPDX-License-Identifier: MIT

import { host, tree } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import { pkg } from "../lib/pkg.ts";

export default /* @__PURE__ */ pkg(({ python3 = pkgs.python3() }) => ({
  name: "python-view",
  version: "0.0.0",
  description: "Show a web page in a window from Python",
  license: "MIT",
  runtimeDeps: [python3],
  output: tree({
    "/usr/lib/python3.13/site-packages/lowland_view.py": host(
      new URL("./lowland_view.py", import.meta.url),
    ),
  }),
}));
