// Builds every package, lists what each has, and runs the shell tests. Goes on after a failure.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, createWriteStream, mkdirSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import * as recipes from "../packages/lowland/src/pkgs/index.ts";
import { build_packages, CACHE } from "../scripts/packages.ts";

const JOBS = Number(process.env.JOBS || 4);
const all = Object.fromEntries(Object.values(recipes).map((recipe) => [recipe().name, recipe()]));
// What others are built with comes first.
const ORDER = [
  ["make"], ["patch"],
  ["perl", "ncurses", "xz", "zlib", "bzip2", "zstd", "pkgconf", "lua", "ca-certificates"],
  ["openssl", "readline", "file"],
  ["curl", "sqlite3"],
];
ORDER.push(Object.keys(all).filter((name) => !ORDER.flat().includes(name)));
const out = new URL("results/", import.meta.url);
mkdirSync(new URL("tests/", out), { recursive: true });
const start = performance.now();
const lines = [];
const say = (line) => {
  lines.push(`[${Math.round((performance.now() - start) / 1000)} s] ${line}`);
  console.log(lines.at(-1));
  writeFileSync(new URL("summary.txt", out), `${lines.join("\n")}\n`);
};
async function pool(items, run) {
  const rest = [...items];
  await Promise.all(Array.from({ length: JOBS }, async () => { while (rest.length) await run(rest.shift()); }));
}
const listing = {};
async function list(node, path, found) {
  if (node.type === "directory") {
    for (const [name, child] of node.entries) await list(child, `${path}/${name}`, found);
    return;
  }
  if (node.type === "symlink") return void (found[path] = { link: node.target });
  const bytes = Buffer.from(await node.data.arrayBuffer());
  found[path] = { mode: node.mode ?? 0o644, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}
for (const names of ORDER)
  await pool(names, async (name) => {
    const began = performance.now();
    try {
      const built = await build_packages(all[name].files);
      await list(built, "", (listing[name] = {}));
      writeFileSync(new URL("files.json", out), JSON.stringify(listing));
      say(`built ${name} in ${Math.round((performance.now() - began) / 1000)} s`);
    } catch (error) {
      say(`FAILED ${name} after ${Math.round((performance.now() - began) / 1000)} s\n${String(error.message).slice(-3000)}`);
    }
  });
const tested = Object.keys(all).filter((name) => !["perl", "pkgconf", "ca-certificates", "e2fsprogs", "apk-tools"].includes(name));
await pool(tested, async (name) => {
  const log = createWriteStream(new URL(`tests/${name}.log`, out));
  await once(log, "open");
  const child = spawn(process.execPath, ["--test", "--test-timeout=600000", "packages/lowland/test/pkgs.test.ts"], {
    env: { ...process.env, PACKAGES: name }, stdio: ["ignore", log, log],
  });
  const [code] = await once(child, "exit");
  say(`${code === 0 ? "tests passed" : "TESTS FAILED"} ${name}`);
});
cpSync(`${CACHE}/logs`, new URL("logs/", out), { recursive: true });
say("done");
