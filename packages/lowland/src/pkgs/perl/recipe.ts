// SPDX-License-Identifier: MIT

import { file } from "../../build/index.ts";
import { busybox } from "../busybox/recipe.ts";
import { patched, pkg, source } from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Only for building other packages: OpenSSL's Configure is a Perl script.
export const perl = pkg(() => ({
  name: "perl",
  version: pin.version,
  description: "General-purpose scripting language",
  license: "Artistic-1.0-Perl OR GPL-1.0-or-later",
  // system(), backticks and pipes run /bin/sh.
  dependencies: [busybox],
  source: patched(source(pin), [file(new URL("./patches/fork.patch", import.meta.url))]),
  // d_fork: Configure only finds a fork() in libc, and the patch adds Perl's own.
  // Configure reads config.over last. Without it, Perl would record when it was
  // built and on which kernel.
  build: `
    cat > config.over <<'END'
cf_time='Thu Jan  1 00:00:00 UTC 1970'
myuname='linux lowland'
osvers=
END
    ./Configure -des -Dprefix=/usr -Darchname=wasm32-linux \\
      -Dcc=cc -Dld=cc -Dar=ar -Dranlib=ranlib -Doptimize=-O2 -Accflags=-D_GNU_SOURCE \\
      -Duse64bitint -Uusedl -Uusenm -Dd_fork=define \\
      -Dprocselfexe='"/proc/self/exe"' \\
      -Dmyhostname=lowland -Dmydomain=.local \\
      -Dcf_by=lowland -Dcf_email=root@localhost -Dperladmin=root@localhost
    make -j$(nproc)
    make DESTDIR=/out install.perl
  `,
}));
