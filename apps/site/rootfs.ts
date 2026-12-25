// SPDX-License-Identifier: MIT
// The live site's system image, which the guest puts a writable layer over.
import { file, host, merge, tree } from "../../packages/lowland/src/build/index.ts";
import * as pkgs from "../../packages/lowland/src/pkgs/index.ts";

const { lib } = pkgs;
const source = (path: string) => host(new URL(path, import.meta.url));

const system = lib.apk.install([pkgs.busybox(), pkgs.apkTools(), pkgs.e2fsprogs()]);

const files = tree({
  "/init": source("init.sh"),
  "/usr/bin/site-init": source("init.sh"),
  "/usr/bin/install-lowland": source("install-system.sh"),
  "/etc/apk/keys/site.rsa.pub": source("keys/site.rsa.pub"),
  "/etc/apk/repositories": file("http://assets.low.land/apk/2/wasm32/Packages.adb\n"),
  "/etc/resolv.conf": file("nameserver 192.0.2.1\n"),
  "/etc/os-release": file(`NAME="Lowland"
ID=lowland
PRETTY_NAME="Lowland"
HOME_URL="https://low.land/"
BUG_REPORT_URL="https://github.com/tombl/distro/issues"
`),
});

export default lib.erofs(merge(system, files), { compression: "deflate" });
