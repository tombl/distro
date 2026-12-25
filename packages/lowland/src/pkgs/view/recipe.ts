// SPDX-License-Identifier: MIT

import { host, tree } from "../../build/value.ts";
import * as lib from "../lib/index.ts";

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "view",
  version: "0.0.0",
  description: "Show a web page served in the machine on a Lowland display",
  license: "MIT",
  src: tree({
    "/view.c": host(new URL("./view.c", import.meta.url)),
    "/view.h": host(new URL("./view.h", import.meta.url)),
  }),
  build: `
    cc -Wall -O2 -o view view.c
    install -Dm755 view "$out/usr/bin/view"
    install -Dm644 view.h "$out/usr/include/lowland/view.h"
  `,
}));
