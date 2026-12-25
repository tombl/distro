// SPDX-License-Identifier: MIT
// The live site's immutable system image:
//   pnpm build:guest && lowland build ./rootfs.ts -o assets/rootfs.erofs
import { file, host, merge, tree } from "../../packages/lowland/src/build/index.ts";
import * as pkgs from "../../packages/lowland/src/pkgs/index.ts";
import { lowland_workspace } from "./packages.ts";
import * as windows from "./src/windows/packages.ts";

const { lib } = pkgs;
const source = (path: string) => host(new URL(path, import.meta.url));

const system = lib.apk.install([
  pkgs.busybox(),
  pkgs.apkTools(),
  pkgs.e2fsprogs(),
  pkgs.view(),
  windows.installer(),
  lowland_workspace(),
]);

const files = tree({
  "/usr/bin/install-lowland": source("install-system.sh"),
  "/etc/resolv.conf": file("nameserver 192.0.2.1\n"),
  "/etc/apk/keys/site.rsa.pub": source("keys/site.rsa.pub"),
  "/etc/apk/repositories": file("http://assets.low.land/apk/wasm32/Packages.adb\n"),
  "/etc/os-release": file(`NAME="Lowland"
ID=lowland
PRETTY_NAME="Lowland"
HOME_URL="https://low.land/"
BUG_REPORT_URL="https://github.com/tombl/distro/issues"
`),
});

export default lib.erofs(merge(system, files), { compression: "deflate" });
