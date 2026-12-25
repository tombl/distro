// SPDX-License-Identifier: MIT
// The guest packages of the window applications. Their browser side has to be
// in build/windows first: run `pnpm build:windows`.
import { host, tree } from "../../../../packages/lowland/src/build/index.ts";
import * as pkgs from "../../../../packages/lowland/src/pkgs/index.ts";
import { version } from "../../version.ts";

const { lib } = pkgs;

const web = (path: string) => host(new URL("../../build/windows/" + path, import.meta.url));
const metadata = { version, license: "MIT" };

export const window_client = lib.pkg(() => ({
  ...metadata,
  name: "window-client",
  description: "Support for apps that open panes",
  runtimeDeps: [pkgs.view()],
  output: tree({ "/www": web("www") }),
}));
