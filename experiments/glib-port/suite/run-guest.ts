// Boots BusyBox and the host directories DIR... and runs SCRIPT in the guest: run-guest.ts SCRIPT DIR...
import { pathToFileURL } from "node:url";
import * as pkgs from "/home/user/workspace/glib/packages/lowland/src/pkgs/index.ts";
import { host, merge } from "/home/user/workspace/glib/packages/lowland/src/build/index.ts";
import { boot } from "/home/user/workspace/glib/packages/lowland/test/pkgs/guest.ts";
import { workStore } from "/home/user/workspace/glib/packages/lowland/ci/store.ts";
const [script, ...dirs] = process.argv.slice(2);
const names = (process.env.PKGS ?? "busybox").split(",");
const root = merge(pkgs.lib.install(...names.map((n) => { const [a, b] = n.split("."); const p = (pkgs as any)[a!](); return b ? p[b] : p; })), ...dirs.map((d) => host(pathToFileURL(d + "/"))));
const t: any = { after() {}, signal: new AbortController().signal };
const guest = await boot(t, root, { store: workStore() } as any, { cpus: 2 });
const r = await guest.run(["sh", "-c", `exec 2>&1; cd /tmp; export HOME=/root; ${script}`]);
process.stdout.write(new TextDecoder().decode(r.stdout));
console.log("status", r.status.code, r.status.signal ?? "");
process.exit(0);
