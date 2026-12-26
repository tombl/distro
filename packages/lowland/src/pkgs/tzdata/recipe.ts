// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// This archive has the data and the compiler for it, which IANA publishes
// separately. musl, and Python's zoneinfo, look in /usr/share/zoneinfo.
//
// Distributions build "fat" files, for programs that only read the format's first
// version. Nothing here does, so these are zic's default, half the size.
// They also have a second copy of each zone that counts leap seconds, in right/.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "tzdata",
  version: pin.version,
  description: "Time zones, such as Europe/Paris, and their daylight saving rules",
  license: "LicenseRef-Public-Domain",
  src: lib.source(pin),
  build: `
    make -j"$CORES" CC=cc VERSION=${pin.version} zic tzdata.zi leapseconds
    zones="$out/usr/share/zoneinfo"
    mkdir -p "$zones"
    ./zic -d "$zones" africa antarctica asia australasia europe northamerica \
      southamerica etcetera factory backward
    cp iso3166.tab zone.tab zone1970.tab zonenow.tab tzdata.zi leapseconds "$zones"
  `,
}));
