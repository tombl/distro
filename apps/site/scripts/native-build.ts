// SPDX-License-Identifier: MIT
// Build the guest applications for this computer, into build/native:
//   node scripts/native-build.ts [app ...]
// Needs cc, esbuild, git, OpenSSL's headers for Terminal, and pnpm install.
import { execFile } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { promisify } from "node:util";

const site = resolve(import.meta.dirname, "..");
const root = resolve(site, "../..");
export const src = site + "/src";
const windows = src + "/windows";
// Laid out like the guest's /usr.
export const prefix = site + "/build/native";
const vendor = prefix + "/src";

export const apps = ["edit", "files", "pick", "plot", "preview", "processes", "terminal"];

const read = (path: string) => readFileSync(path, "utf8");
const execute = promisify(execFile);
async function run(command: string, ...args: string[]) {
  try {
    const { stdout, stderr } = await execute(command, args, { maxBuffer: 1 << 26 });
    process.stderr.write(stderr);
    return stdout;
  } catch (error) {
    const { stderr, message } = error as Error & { stderr?: string };
    console.error(stderr || message);
    throw error;
  }
}

export const bundle = (entry: string, ...options: string[]) =>
  run("esbuild", `${src}/${entry}`, "--bundle", "--format=esm", "--log-level=warning", ...options);

// The same sources as src/windows/packages.ts.
const repositories = {
  pico: ["https://github.com/h2o/picohttpparser", "dd573d8fa9264c646a400e96ce9f07dea6f156e4"],
  wslay: ["https://github.com/tatsuhiro-t/wslay", "c9a84aa6df8512584c77c8cd15be9536b89c35aa"],
} as const;

async function fetchSource(name: string, fill: (directory: string) => Promise<unknown>) {
  if (existsSync(`${vendor}/${name}`)) return;
  mkdirSync(vendor, { recursive: true });
  const directory = mkdtempSync(`${vendor}/.${name}-`);
  await fill(directory);
  renameSync(directory, `${vendor}/${name}`);
}

const fetchSources = () =>
  Promise.all(
    Object.entries(repositories).map(([name, [url, commit]]) =>
      fetchSource(name, async (directory) => {
        await run("git", "init", "-q", directory);
        await run("git", "-C", directory, "fetch", "-q", "--depth=1", url, commit);
        await run("git", "-C", directory, "checkout", "-q", commit);
      }),
    ),
  );

const cc = (name: string, ...args: string[]) =>
  run(
    "cc",
    "-g",
    "-Os",
    "-Wall",
    `-DAPP_SHARE="${prefix}/share"`,
    "-DAPP_LISTEN=INADDR_LOOPBACK",
    `-I${prefix}/include`,
    `-I${vendor}/pico`,
    `-I${windows}/lib`,
    ...args,
    "-o",
    `${prefix}/bin/${name}`,
  );

const program = (app: string) =>
  app === "terminal"
    ? cc(
        app,
        `-I${vendor}/wslay/lib/includes`,
        '-DWSLAY_VERSION="1.1.1"',
        "-DHAVE_ARPA_INET_H",
        "-DHAVE_NETINET_IN_H",
        `${windows}/terminal/terminal.c`,
        `${vendor}/pico/picohttpparser.c`,
        ...globSync(vendor + "/wslay/lib/wslay_*.c"),
        "-lcrypto",
      )
    : cc(
        app,
        `${windows}/${app}/${app}.c`,
        windows + "/lib/http.c",
        vendor + "/pico/picohttpparser.c",
      );

// The guest's own scripts and launchers, pointed at this build.
function script(source: string, target: string) {
  mkdirSync(dirname(`${prefix}/${target}`), { recursive: true });
  writeFileSync(`${prefix}/${target}`, read(source).replaceAll("/usr/", prefix + "/"));
  chmodSync(`${prefix}/${target}`, 0o755);
}

export async function build(names = apps) {
  await fetchSources();
  script(windows + "/open", "bin/open");
  script(windows + "/open", "bin/xdg-open");
  script(windows + "/preview/table", "bin/table");
  script(windows + "/preview/launch", "lib/preview/launch");
  script(windows + "/lib/desktop.sh", "share/lowland/desktop.sh");
  for (const app of apps)
    for (const file of globSync(`${windows}/${app}/*.desktop`))
      script(file, "share/applications/" + basename(file));
  const view = root + "/packages/lowland/src/pkgs/view";
  mkdirSync(prefix + "/include/lowland", { recursive: true });
  copyFileSync(view + "/view.h", prefix + "/include/lowland/view.h");
  const results = await Promise.allSettled([
    cc("view", "-I" + view, view + "/view.c"),
    run(process.execPath, site + "/scripts/windows.ts", prefix + "/share"),
    ...names.map(program),
  ]);
  for (const result of results) if (result.status === "rejected") throw result.reason;
}

if (import.meta.main) {
  const names = process.argv.slice(2);
  const unknown = names.find((name) => !apps.includes(name));
  if (unknown) {
    console.error(`Unknown app ${unknown}. Expected one of ${apps.join(", ")}.`);
    process.exit(2);
  }
  await build(names.length ? names : apps).catch(() => process.exit(1));
}
