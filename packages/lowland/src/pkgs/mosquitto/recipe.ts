// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Plugins are shared libraries, so there are none, nor the dynamic security
// tool that configures one. On Linux, its makefiles export functions for them
// with an option that wasm-ld doesn't have. UNAME avoids that, and then epoll has
// to be asked for.
//
// SQLite is for a plugin, and GMock for its tests. libedit, for an interactive
// mosquitto_ctrl, and libmicrohttpd, for its web interface, aren't packaged.
export default /* @__PURE__ */ lib.pkg(({ cjson = pkgs.cjson(), openssl = pkgs.openssl() }) => ({
  name: "mosquitto",
  version: pin.version,
  description: "MQTT message broker and clients",
  license: "EPL-2.0 OR BSD-3-Clause",
  src: lib.source(pin, {
    patches: [host(new URL("./patches/clone-daemon.patch", import.meta.url))],
  }),
  buildDeps: [cjson, openssl.dev],
  cache: lib.ccache(),
  build: `
    set -- CFLAGS="-O2 -std=gnu99" CPPFLAGS=-DWITH_EPOLL UNAME=wasm \
      WITH_SHARED_LIBRARIES=no WITH_STATIC_LIBRARIES=yes WITH_DOCS=no WITH_SQLITE=no \
      WITH_EDITLINE=no WITH_HTTP_API=no WITH_GMOCK=no
    make -j"$CORES" -C libcommon "$@" libmosquitto_common.a
    for dir in lib src client apps/mosquitto_passwd; do
      make -j"$CORES" -C $dir "$@"
    done
    install -Dm755 src/mosquitto "$out/usr/bin/mosquitto"
    for name in client/mosquitto_pub client/mosquitto_sub client/mosquitto_rr \
        apps/mosquitto_passwd/mosquitto_passwd; do
      install -Dm755 $name "$out/usr/bin/\${name##*/}"
    done
    install -Dm644 mosquitto.conf "$out/etc/mosquitto/mosquitto.conf"
  `,
}));
