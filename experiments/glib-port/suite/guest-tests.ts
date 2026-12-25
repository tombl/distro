// Runs GLib's installed tests, cross-compiled into DIR, in a guest: guest-tests.ts DIR OUT [FILTER]
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { bash, busybox, coreutils, lib } from "/home/user/workspace/glib/packages/lowland/src/pkgs/index.ts";
import { host, merge } from "/home/user/workspace/glib/packages/lowland/src/build/index.ts";
import { boot } from "/home/user/workspace/glib/packages/lowland/test/pkgs/guest.ts";
import { workStore } from "/home/user/workspace/glib/packages/lowland/ci/store.ts";
const [dir, out, filter = "."] = process.argv.slice(2);
const cleanups: (() => unknown)[] = [];
const t: any = { after: (f: () => unknown) => cleanups.push(f), signal: new AbortController().signal };
const root = merge(lib.install(busybox()), host(pathToFileURL(dir + "/")));
const options = { store: workStore() } as any;
const names = (await Promise.all((await readdir(`${dir}/usr/share/installed-tests/glib`)).filter((n) => n.endsWith(".test") && new RegExp(filter).test(n)).sort()
  .map(async (n) => [n.slice(0, -5), (await readFile(`${dir}/usr/share/installed-tests/glib/${n}`, "utf8")).match(/^Exec=(.*)$/m)![1]] as const)));
await mkdir(out, { recursive: true });
let guest: any;
const fresh = async () => { for (const c of cleanups.splice(0)) await c(); guest = await boot(t, root, options, { cpus: Number(process.env.CPUS ?? 2) }); };
await fresh();
for (const [name, exec] of names) {
  const start = Date.now();
  let status = "hang", output = "";
  const run = guest.run(["sh", "-c", `mkdir -p /tmp/${name}; cd /tmp/${name}; export HOME=/tmp/${name}; timeout -k 5 ${process.env.LIMIT ?? 100} ${exec} > /tmp/out 2>&1 < /dev/null; s=$?; cat /tmp/out; killall -9 dbus-daemon 2>/dev/null; rm -rf /tmp/${name}; exit $s`]);
  const r: any = await Promise.race([run.catch((e: unknown) => ({ error: e })), new Promise((f) => setTimeout(f, (Number(process.env.LIMIT ?? 100) + 25) * 1000))]);
  if (r?.status) { status = r.status.signal ?? String(r.status.code); output = new TextDecoder().decode(r.stdout); }
  else { output = String(r?.error); await fresh(); }
  await writeFile(`${out}/${name}.log`, output);
  const ok = (output.match(/^\s*ok /gm) ?? []).length, bad = (output.match(/^\s*not ok /gm) ?? []).length, skip = (output.match(/^\s*ok .*# SKIP/gm) ?? []).length;
  console.log(`${status}\t${name}\t${ok}\t${bad}\t${skip}\t${((Date.now() - start) / 1000).toFixed(1)}s`);
}
for (const c of cleanups.splice(0)) await c();
process.exit(0);
