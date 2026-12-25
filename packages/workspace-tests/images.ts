// SPDX-License-Identifier: MIT
// The systems the tests boot. They differ only in /etc/session, which starts
// the root app.
import { readFileSync } from "node:fs";
import { type Artifact, file, host, merge, tree } from "../lowland/src/build/index.ts";
import * as pkgs from "../lowland/src/pkgs/index.ts";
import * as windows from "../../apps/site/src/windows/packages.ts";

const { lib } = pkgs;
const source = (path: string) => host(new URL(path, import.meta.url));

const metadata = { description: "Read a few good quotations", license: "MIT" };
const guide_pictures = lib.pkg(() => ({
  name: "guide-pictures",
  version: "1.0",
  description: "Pictures for the pocket guide",
  license: "MIT",
  output: tree({ "/usr/share/guide.svg": file("<svg/>\n") }),
}));
const guide = lib.pkg(({ version = "1.1" }) => ({
  name: "guide",
  version,
  description: "Pocket guide to the shell",
  license: "MIT",
  runtimeDeps: [guide_pictures()],
  output: tree({ "/usr/share/guide.txt": file(`Guide ${version}-r0\n`) }),
}));
const quotes_data = lib.pkg(() => ({
  ...metadata,
  name: "quotes-data",
  version: "2.0",
  description: "Quotations for quotes",
  output: tree({
    "/usr/share/quotes.txt": file("Simplicity is prerequisite for reliability.\n"),
  }),
}));
const quotes = lib.pkg(() => ({
  ...metadata,
  name: "quotes",
  version: "2.0",
  runtimeDeps: [quotes_data()],
  output: tree({
    "/usr/bin/quotes": file("#!/bin/sh\nexec preview /usr/share/quotes.txt\n", { mode: 0o755 }),
    "/usr/share/applications/example.Quotes.desktop": file(
      "[Desktop Entry]\nType=Application\nName=Quotes\nExec=quotes\n",
    ),
  }),
}));

/** What the Packages app finds to install, without a network. */
export const repository = lib.apk.repository([
  guide(),
  guide_pictures(),
  pkgs.jq(),
  quotes(),
  quotes_data(),
]);

const { installer: _, ...applications } = windows;
const system = lib.apk.install([
  pkgs.busybox(),
  pkgs.git(),
  pkgs.sqlite3(),
  ...Object.values(applications).map((recipe) => recipe()),
  // One package starts out of date.
  guide({ version: "1.0" }),
  guide_pictures(),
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
  "/etc/apk/repositories": file("/srv/packages/wasm32/Packages.adb\n"),
  "/www": source("guest/www"),
  ...Object.fromEntries(
    ["notes", "system", "processes"].map((command) => [
      `/www/cgi-bin/new-${command}`,
      file(launch.replace("@command@", command), { mode: 0o755 }),
    ]),
  ),
});

/** An image whose session is `command`. `signed` holds what writeTestRepository() wrote. */
export const image = (command: string, signed: URL): Artifact =>
  lib.erofs(
    merge(
      system,
      files,
      tree({
        "/etc/session": file(`#!/bin/sh\nexec /usr/bin/${command}\n`, { mode: 0o755 }),
        "/etc/apk/keys/windows-test.rsa.pub": host(new URL("test.rsa.pub", signed)),
        "/srv/packages": host(new URL("packages", signed)),
      }),
    ),
    { compression: "deflate" },
  );
