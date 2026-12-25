// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The patch makes the "daemon" option an error, since it needs fork().
//
// Plugins are shared libraries, so there are none, nor the dynamic security
// tool that configures one.
export default /* @__PURE__ */ lib.pkg(({ cjson = pkgs.cjson(), openssl = pkgs.openssl() }) => ({
  name: "mosquitto",
  version: pin.version,
  description: "MQTT message broker and clients",
  license: "EPL-2.0 OR BSD-3-Clause",
  src: lib.source(pin, {
    patches: [host(new URL("./patches/no-daemon.patch", import.meta.url))],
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
    install -Dm755 src/mosquitto "$out/usr/sbin/mosquitto"
    for name in client/mosquitto_pub client/mosquitto_sub client/mosquitto_rr \
        apps/mosquitto_passwd/mosquitto_passwd; do
      install -Dm755 $name "$out/usr/bin/\${name##*/}"
    done
    install -Dm644 mosquitto.conf "$out/etc/mosquitto/mosquitto.conf"
  `,
}));
