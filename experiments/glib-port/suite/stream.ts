// Like run-guest.ts, but prints output as it comes: stream.ts SCRIPT DIR...
import { pathToFileURL } from "node:url";
import * as pkgs from "/home/user/workspace/glib/packages/lowland/src/pkgs/index.ts";
import { host, merge } from "/home/user/workspace/glib/packages/lowland/src/build/index.ts";
import { boot } from "/home/user/workspace/glib/packages/lowland/test/pkgs/guest.ts";
import { workStore } from "/home/user/workspace/glib/packages/lowland/ci/store.ts";
const [script, ...dirs] = process.argv.slice(2);
const root = merge(pkgs.lib.install(...(process.env.PKGS ?? "busybox").split(",").map((n) => (pkgs as any)[n]())), ...dirs.map((d) => host(pathToFileURL(d + "/"))));
const guest = await boot({ after() {}, signal: new AbortController().signal } as any, root, { store: workStore() } as any, { cpus: Number(process.env.CPUS ?? 2) });
const c = await guest.spawn(["sh", "-c", `exec 2>&1; cd /tmp; export HOME=/tmp; ${script}`]);
for await (const x of c.stdout) process.stdout.write(x);
console.log("status", await c.status); process.exit(0);
