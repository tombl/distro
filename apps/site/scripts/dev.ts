// SPDX-License-Identifier: MIT
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { dirname, resolve } from "node:path";

// Keep the same module graph as the deployment, with stable URLs and no cache.
// Link the compiler output so a save never has to copy or hash the kernel.
const site = "build/dev";
function link(source: string, path: string) {
  const dest = `${site}/${path}`;
  mkdirSync(dirname(dest), { recursive: true });
  symlinkSync(resolve(source), dest);
}

const lowland = "node_modules/lowland";
for (const path of [
  "assets/rootfs.erofs",
  `${lowland}/assets/agent.cpio`,
  `${lowland}/assets/vmlinux.wasm`,
]) {
  if (!existsSync(path))
    throw new Error(
      `Missing ${path}. Run pnpm artifacts in apps/site or copy the three native files.`,
    );
}

rmSync(site, { recursive: true, force: true });
link("index.html", "index.html");
for (const name of readdirSync("public")) link("public/" + name, name);
link("build/service-worker.js", "service-worker.js");
for (const name of readdirSync("build/modules")) link("build/modules/" + name, "modules/" + name);
link("node_modules/@lowland/bridge-site/client.js", "modules/bridge.js");
link(lowland + "/dist", "modules/lowland/dist");
link(lowland + "/assets", "modules/lowland/assets");
execFileSync(process.execPath, ["scripts/image.ts", "assets/rootfs.erofs", site]);

process.env.PORT ??= "4321";
process.env.SITE = resolve(site);
await import("../../../experiments/windows/serve.mjs");
console.log(`http://localhost:${process.env.PORT}/?live=1`);
const compiler = spawn("pnpm", ["run", "compile", "--watch", "--preserveWatchOutput"], {
  stdio: "inherit",
});
compiler.on("exit", (code) => process.exit(code ?? 1));
