// guest.ts SCRIPT [GUEST=HOST...]: runs a shell script in a guest that has busybox, Ruby and the host files.
// WORK is build.sh's directory. RUBY picks ruby.spill (the default) or ruby.opt. CPUS sets the CPUs.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { workStore } from "../../packages/lowland/ci/store.ts";
import { host, merge, tree } from "../../packages/lowland/src/build/index.ts";
import * as pkgs from "../../packages/lowland/src/pkgs/index.ts";
import { boot } from "../../packages/lowland/test/pkgs/guest.ts";

process.umask(0o022);
const work = process.env.WORK ?? `${process.env.HOME}/ruby-work`;
const [script, ...files] = process.argv.slice(2);
const file = (path: string) => host(pathToFileURL(resolve(path)));
const cleanups: (() => unknown)[] = [];
const t: any = { after: (f: any) => cleanups.push(f), signal: new AbortController().signal };
const root = merge(
  pkgs.lib.install(pkgs.busybox()),
  file(`${work}/install`),
  tree({
    "/usr/bin/ruby": file(`${work}/${process.env.RUBY ?? "ruby.spill"}`),
    ...Object.fromEntries(
      files.map((f) => {
        const at = f.indexOf("=");
        return [f.slice(0, at), file(f.slice(at + 1))];
      }),
    ),
  }),
);
const guest = await boot(t, root, { store: workStore() }, { cpus: Number(process.env.CPUS ?? 1) });
const setup = `mkdir -p /etc; echo root:x:0:0:root:/root:/bin/sh > /etc/passwd; echo root:x:0: > /etc/group
echo 127.0.0.1 localhost > /etc/hosts; export HOME=/tmp TMPDIR=/tmp\n`;
const child = await guest.run(["sh", "-c", setup + script], { cwd: "/tmp" });
process.stdout.write(child.stdout);
process.stderr.write(child.stderr);
for (const f of cleanups) await f();
process.exit(child.status.code ?? 1);
