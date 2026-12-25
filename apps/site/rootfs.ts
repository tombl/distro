// SPDX-License-Identifier: MIT
// The live site's immutable system image:
//   pnpm build:guest && lowland build ./rootfs.ts -o assets/rootfs.erofs
import { file, host, merge, symlink, tree } from "lowland/build";
import * as pkgs from "lowland/pkgs";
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
  "/init": source("init.sh"),
  "/sbin/site-init": source("init.sh"),
  "/sbin/install-lowland": source("install-system.sh"),
  "/etc/resolv.conf": symlink("../proc/net/pnp"),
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
