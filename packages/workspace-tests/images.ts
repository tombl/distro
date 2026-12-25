// SPDX-License-Identifier: MIT
// The systems the tests boot. They differ only in /etc/session, which starts
// the root app.
import { readFileSync } from "node:fs";
import { type Artifact, file, host, merge, tree } from "../lowland/src/build/index.ts";
import * as pkgs from "../lowland/src/pkgs/index.ts";
import * as windows from "../../apps/site/src/windows/packages.ts";

const { lib } = pkgs;
const source = (path: string) => host(new URL(path, import.meta.url));

const system = lib.apk.install([
  pkgs.busybox(),
  pkgs.git(),
  pkgs.sqlite3(),
  ...Object.values(windows).map((recipe) => recipe()),
]);

const launch = readFileSync(
  new URL("../../apps/site/src/windows/launch.cgi", import.meta.url),
  "utf8",
);
const files = tree({
  "/init": source("guest/init.sh"),
  "/root/README.md": source("guest/README.md"),
  "/root/guide": source("guest/guide"),
  "/usr/bin/notes": source("guest/notes"),
  "/usr/bin/system": source("guest/system"),
  "/usr/bin/tiles": source("guest/tiles"),
  // The pager highlights unified diffs itself. Leave terminal colours alone.
  "/etc/gitconfig": file("[color]\n  pager = false\n"),
  "/etc/profile": source("guest/profile"),
  "/www": source("guest/www"),
  ...Object.fromEntries(
    ["notes", "system"].map((command) => [
      `/www/cgi-bin/new-${command}`,
      file(launch.replace("@command@", command), { mode: 0o755 }),
    ]),
  ),
});

/** An image whose session is `command`. */
export const image = (command: string): Artifact =>
  lib.erofs(
    merge(
      system,
      files,
      tree({
        "/etc/session": file(`#!/bin/sh\nexec /usr/bin/${command}\n`, { mode: 0o755 }),
      }),
    ),
    { compression: "deflate" },
  );
