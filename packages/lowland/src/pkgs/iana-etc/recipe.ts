// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// musl reads /etc/services for getservbyname() and for a name such as "https"
// in getaddrinfo(). It has its own list of protocols, but some programs read
// the file.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "iana-etc",
  version: pin.version,
  description: "Names of network services and protocols, /etc/services and /etc/protocols",
  license: "CC0-1.0",
  src: lib.source(pin),
  build: `
    install -Dm644 -t "$out/etc" services protocols
  `,
}));
