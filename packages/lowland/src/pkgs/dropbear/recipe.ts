// SPDX-License-Identifier: MIT

import { file, host, tree } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Changes to default_options.h. Most remove something that needs fork().
const OPTIONS = `
/* The server forks for each connection, so serve one on standard input and
   output and let another program listen. */
#define NON_INETD_MODE 0
#define INETD_MODE 1
#define DROPBEAR_REEXEC 0

/* Public keys only. Passwords would need crypt() and a user database on the
   server. Without them, the client fails at once instead of asking for one,
   and doesn't need the askpass helper, which forks. */
#define DROPBEAR_SVR_PASSWORD_AUTH 0
#define DROPBEAR_SVR_PUBKEY_AUTH 1
#define DROPBEAR_CLI_PASSWORD_AUTH 0

#define DROPBEAR_CLI_PROXYCMD 0
#define DROPBEAR_CLI_NETCAT 0
#define DROPBEAR_SVR_AGENTFWD 1
#define DROPBEAR_CLI_AGENTFWD 1

/* Needs popen(). */
#define DROPBEAR_X11FWD 0
/* That program is part of OpenSSH. */
#define DROPBEAR_SFTPSERVER 0

#define DEFAULT_PATH "/usr/local/bin:/usr/bin"
#define DEFAULT_ROOT_PATH "/usr/local/bin:/usr/bin"
`;

// The patch starts commands with posix_spawn(), and terminal sessions with
// clone().
export default /* @__PURE__ */ lib.pkg(({ zlib = pkgs.zlib(), busybox = pkgs.busybox() }) => ({
  name: "dropbear",
  version: pin.version,
  description: "Small SSH server and client",
  // Besides Dropbear's own MIT: atomicio.c, loginrec.c and strlcat() are
  // BSD-2-Clause, sshpty.c is Tatu Ylonen's, and LibTomMath is Unlicense.
  // LibTomCrypt, curve25519.c and sntrup761.c are in the public domain.
  license: "MIT AND BSD-2-Clause AND SSH-short AND Unlicense",
  src: tree({
    "/": lib.source(pin, {
      patches: [host(new URL("./patches/posix-spawn.patch", import.meta.url))],
    }),
    "/localoptions.h": file(OPTIONS),
  }),
  buildDeps: [zlib],
  runtimeDeps: [busybox],
  cache: lib.ccache(),
  // Nothing calls daemon(), but without this answer Dropbear compiles its own,
  // which forks.
  env: { ac_cv_func_daemon: "yes" },
  // Nothing here writes or reads records of who logged in. Alpine and Debian
  // turn these off too. Its hardening makes programs dynamic where -pie links,
  // unless they are to be static.
  build: `
    ./configure --prefix=/usr --sbindir=/usr/bin --enable-static --disable-lastlog \
      --disable-wtmp --disable-utmp
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
