// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// This archive includes both the data and zic. Use zic's default slim files
// for musl and Python's zoneinfo, without a second leap-second tree in right/.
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
