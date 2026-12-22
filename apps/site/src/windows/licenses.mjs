// SPDX-License-Identifier: MIT
// Include the notices for only the packages bundled into the editor.
import { readFileSync, existsSync } from "node:fs";
import { dirname } from "node:path";

const { inputs } = JSON.parse(readFileSync("inputs.json", "utf8"));
const packages = new Set();
for (const path of Object.keys(inputs)) {
  if (!path.includes("node_modules/")) continue;
  let dir = dirname(path);
  while (!existsSync(dir + "/package.json") && dir !== dirname(dir)) dir = dirname(dir);
  packages.add(dir);
}
for (const dir of [...packages].sort()) {
  const { name, version } = JSON.parse(readFileSync(dir + "/package.json", "utf8"));
  console.log(name, version);
  console.log(readFileSync(dir + "/LICENSE", "utf8"));
}
