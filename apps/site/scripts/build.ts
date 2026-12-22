// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import {
  cpSync,
  globSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";

// Preserve package-relative URLs for the kernel, initramfs and module workers.
// One immutable directory keeps the import graph intact without a bundler.
const modules = "dist/modules";
rmSync("dist", { recursive: true, force: true });
cpSync("build/modules", modules, { recursive: true });
cpSync("build/service-worker.js", "dist/service-worker.js");
const sources = globSync(
  "dist/{browser,bytes,devices,guest,internal,machine,network,virtio}/**/*.js",
  {
    cwd: "node_modules/lowland",
  },
);
for (const path of [...sources, "assets/agent.cpio", "assets/vmlinux.wasm"]) {
  cpSync("node_modules/lowland/" + path, modules + "/lowland/" + path);
}
cpSync("node_modules/@lowland/bridge-site/client.js", modules + "/bridge.js");

const hash = createHash("sha256");
for (const path of globSync("**/*.*", { cwd: modules }).sort()) {
  const bytes = readFileSync(modules + "/" + path);
  hash
    .update(path)
    .update("\0" + bytes.length + "\0")
    .update(bytes);
}
const assets = "assets/" + hash.digest("hex").slice(0, 20);
mkdirSync("dist/assets");
renameSync(modules, "dist/" + assets);
cpSync("public", "dist", { recursive: true });
writeFileSync(
  "dist/index.html",
  readFileSync("index.html", "utf8").replaceAll("./modules/", "./" + assets + "/"),
);
