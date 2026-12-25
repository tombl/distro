// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// nginx normally runs a master process and forks workers, which share memory
// that they map. It can also serve everything from one process. The patch makes
// that the default where configure finds no fork(), and has it allocate the
// "shared" memory. The cache manager and cache loader are processes too, so
// nothing trims a proxy_cache. Upstream's reload breaks a server without a
// master, on any system, so the patch refuses it: restart nginx instead.
export default /* @__PURE__ */ lib.pkg(
  ({ openssl = pkgs.openssl(), pcre2 = pkgs.pcre2(), zlib = pkgs.zlib() }) => ({
    name: "nginx",
    version: pin.version,
    description: "HTTP server, reverse proxy and load balancer",
    license: "BSD-2-Clause",
    src: lib.source(pin, {
      patches: [host(new URL("./patches/one-process.patch", import.meta.url))],
    }),
    buildDeps: [openssl.dev, pcre2.dev, zlib],
    cache: lib.ccache(),
    build: `
    ./configure --prefix=/etc/nginx --sbin-path=/usr/sbin/nginx \
      --conf-path=/etc/nginx/nginx.conf --pid-path=/run/nginx.pid \
      --error-log-path=/var/log/nginx/error.log --http-log-path=/var/log/nginx/access.log \
      --http-client-body-temp-path=/var/tmp/nginx-client-body \
      --http-proxy-temp-path=/var/tmp/nginx-proxy \
      --http-fastcgi-temp-path=/var/tmp/nginx-fastcgi \
      --http-uwsgi-temp-path=/var/tmp/nginx-uwsgi --http-scgi-temp-path=/var/tmp/nginx-scgi \
      --with-cc=cc --with-cc-opt="-O2 -Wno-sign-compare" --with-ld-opt=-Wl,--strip-debug \
      --with-http_ssl_module --with-http_v2_module --with-http_realip_module \
      --with-http_sub_module --with-http_gunzip_module --with-http_gzip_static_module \
      --with-http_stub_status_module --with-http_auth_request_module \
      --with-stream --with-stream_ssl_module
    make -j"$CORES"
    make DESTDIR="$out" install
    rm -rf "$out/run" "$out"/etc/nginx/*.default
    mkdir -p "$out/var/tmp"
  `,
  }),
);
