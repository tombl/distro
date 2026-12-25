// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// nginx normally runs a master process and forks workers, which share memory
// that they map. With the patch, one process serves everything. The cache
// manager and cache loader are processes too, so nothing trims a proxy_cache.
// To change the configuration, restart nginx: it can't reload without a master.
//
// It has the modules that nginx.org, Alpine and Debian all build. They make some
// of them loadable, which can't work here, so mail and stream are built in, and
// those for XSLT, GD, GeoIP and Perl, whose libraries aren't packaged, are left
// out. -Wno-sign-compare is for musl's CMSG_NXTHDR(), which compares a long with
// an unsigned long, and nginx makes warnings errors. nginx also asks for debug
// information, half of the program, and has no option not to.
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
    ./configure --prefix=/etc/nginx --sbin-path=/usr/bin/nginx \
      --conf-path=/etc/nginx/nginx.conf --pid-path=/run/nginx.pid \
      --error-log-path=/var/log/nginx/error.log --http-log-path=/var/log/nginx/access.log \
      --http-client-body-temp-path=/var/tmp/nginx-client-body \
      --http-proxy-temp-path=/var/tmp/nginx-proxy \
      --http-fastcgi-temp-path=/var/tmp/nginx-fastcgi \
      --http-uwsgi-temp-path=/var/tmp/nginx-uwsgi --http-scgi-temp-path=/var/tmp/nginx-scgi \
      --with-cc=cc --with-cc-opt="-O2 -Wno-sign-compare" --with-ld-opt=-Wl,--strip-debug \
      --with-threads --with-http_ssl_module --with-http_v2_module --with-http_v3_module \
      --with-http_realip_module --with-http_addition_module --with-http_sub_module \
      --with-http_dav_module --with-http_flv_module --with-http_mp4_module \
      --with-http_gunzip_module --with-http_gzip_static_module \
      --with-http_auth_request_module --with-http_random_index_module \
      --with-http_secure_link_module --with-http_slice_module --with-http_stub_status_module \
      --with-mail --with-mail_ssl_module --with-stream --with-stream_ssl_module \
      --with-stream_realip_module --with-stream_ssl_preread_module
    make -j"$CORES"
    make DESTDIR="$out" install
    rm -rf "$out/run" "$out"/etc/nginx/*.default
    mkdir -p "$out/var/tmp"
  `,
  }),
);
