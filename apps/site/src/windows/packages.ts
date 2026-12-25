// SPDX-License-Identifier: MIT
// The guest packages of the window applications. Their browser side has to be
// in build/windows first: run `pnpm build:windows`.
import { host, symlink, tree, union } from "../../../../packages/lowland/src/build/index.ts";
import * as pkgs from "../../../../packages/lowland/src/pkgs/index.ts";
import { version } from "../../version.ts";
import picohttpparser from "./lib/picohttpparser.json" with { type: "json" };
import wslay from "./terminal/wslay.json" with { type: "json" };

const { lib } = pkgs;
type Recipe = () => pkgs.lib.Package;

const source = (path: string) => host(new URL(path, import.meta.url));
const web = (path: string) => host(new URL("../../build/windows/" + path, import.meta.url));
const metadata = { version, license: "MIT" };

/** The program that serves an application's page. */
const server = (name: string) =>
  lib.pkg(() => ({
    name: `${name}-server`,
    version,
    src: tree({
      "/lib/http.c": source("lib/http.c"),
      "/lib/http.h": source("lib/http.h"),
      "/pico": lib.source(picohttpparser),
      "/app.c": source(`${name}/${name}.c`),
    }),
    buildDeps: [pkgs.view()],
    build: `
      cc -Os -Wall -Ipico -Ilib app.c lib/http.c pico/picohttpparser.c -o app
      install -Dm755 app "$out/usr/bin/${name}"
      sed -n 1,25p pico/picohttpparser.c > LICENSE.pico
      install -Dm644 LICENSE.pico "$out/usr/share/${name}/LICENSE.pico"
    `,
  }))().output;

const terminal_server = lib.pkg(() => ({
  name: "terminal-server",
  version,
  src: tree({
    "/lib/http.h": source("lib/http.h"),
    "/pico": lib.source(picohttpparser),
    "/wslay": lib.source(wslay),
    "/terminal.c": source("terminal/terminal.c"),
  }),
  buildDeps: [pkgs.view(), pkgs.openssl().dev],
  build: `
    cc -Os -Wall -Ipico -Iwslay/lib/includes -Ilib \\
      -DWSLAY_VERSION='"${wslay.version}"' -DHAVE_ARPA_INET_H -DHAVE_NETINET_IN_H \\
      terminal.c pico/picohttpparser.c wslay/lib/wslay_*.c -lcrypto -o terminal
    install -Dm755 terminal "$out/usr/bin/terminal"
    sed -n 1,25p pico/picohttpparser.c > LICENSE.pico
    install -Dm644 LICENSE.pico "$out/usr/share/terminal/LICENSE.pico"
    install -Dm644 wslay/COPYING "$out/usr/share/terminal/LICENSE.wslay"
  `,
}));

interface Application {
  readonly description: string;
  readonly license?: string;
  /** Its Desktop Entry, for the launcher. */
  readonly entry?: string;
  readonly server?: pkgs.lib.Package["output"];
  readonly runtimeDeps?: readonly Recipe[];
  readonly files?: Parameters<typeof tree>[0];
}

const application = (name: string, options: Application): Recipe =>
  lib.pkg(() => {
    const { description, license, entry, runtimeDeps = [], files = {} } = options;
    return {
      ...metadata,
      ...(license && { license }),
      name,
      description,
      runtimeDeps: [pkgs.view(), ...runtimeDeps.map((dep) => dep())],
      output: union(
        options.server ?? server(name),
        tree({
          [`/usr/share/${name}`]: web(name),
          ...(entry && { [`/usr/share/applications/${entry}`]: source(`${name}/${entry}`) }),
          ...files,
        }),
      ),
    };
  });

export const window_client = lib.pkg(() => ({
  ...metadata,
  name: "window-client",
  description: "Support for apps that open panes",
  runtimeDeps: [pkgs.view()],
  output: tree({ "/www": web("www") }),
}));

export const desktop_entries = lib.pkg(() => ({
  ...metadata,
  name: "desktop-entries",
  description: "Launchers for the standard apps",
  runtimeDeps: [pkgs.busybox()],
  output: tree({
    "/usr/share/lowland/desktop.sh": source("lib/desktop.sh"),
    "/usr/bin/xdg-open": source("open"),
  }),
}));

export const terminal = application("terminal", {
  description: "A shell in a pane",
  entry: "land.low.Terminal.desktop",
  server: terminal_server().output,
  runtimeDeps: [window_client, pkgs.busybox],
});

export const edit = application("edit", {
  description: "Edit text files in a pane",
  entry: "land.low.Edit.desktop",
});

export const preview = application("preview", {
  description: "Read Markdown, tables, code and images",
  // It includes d3-dsv.
  license: "MIT AND ISC",
  entry: "land.low.Preview.desktop",
  runtimeDeps: [pkgs.busybox],
  files: {
    "/usr/lib/preview/launch": source("preview/launch"),
    "/usr/bin/table": source("preview/table"),
  },
});

export const files = application("files", {
  description: "Browse, rename, import and download files",
  entry: "land.low.Files.desktop",
  runtimeDeps: [pkgs.busybox, desktop_entries, preview, edit, terminal],
});

export const pick = application("pick", { description: "Choose one line and print it" });

export const plot = application("plot", { description: "Chart columns of numbers, live" });

export const processes = application("processes", {
  description: "Find a busy program and stop it",
  entry: "land.low.Processes.desktop",
});

export const packages = application("packages", {
  description: "Browse, install and update packages",
  entry: "land.low.Packages.desktop",
  runtimeDeps: [pkgs.apkTools, desktop_entries],
});

export const installer = application("installer", {
  description: "Install Lowland on a disk in this browser",
  entry: "land.low.Installer.desktop",
  runtimeDeps: [pkgs.busybox],
});

export const open = lib.pkg(() => ({
  ...metadata,
  name: "open",
  description: "Open a file in its default app",
  runtimeDeps: [preview(), files(), desktop_entries()],
  output: tree({ "/usr/bin/open": symlink("xdg-open") }),
}));

export const workspace = lib.pkg(() => ({
  ...metadata,
  name: "workspace",
  description: "Panes, tabs and the command menu",
  runtimeDeps: [terminal(), desktop_entries()],
  output: tree({
    "/www/cgi-bin/applications": source("workspace/applications.cgi"),
    "/usr/bin/workspace": source("workspace/workspace"),
    "/www/workspace": web("workspace"),
  }),
}));
