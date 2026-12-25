// SPDX-License-Identifier: MIT

// Builds the seed of the recipes with Nix, and puts it into .cache in place of
// a download. It is an error if the recipes ask for another one: after a change
// to Clang, musl or BusyBox, `node scripts/seed.ts --pin` makes them ask for
// this one, which builds every package again.

import { execFileSync } from "node:child_process";
import { openAsBlob } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { diskStore } from "../packages/lowland/src/node/store.ts";
import pins from "../packages/lowland/src/pkgs/lib/seed.json" with { type: "json" };
import { CACHE } from "./packages.ts";

const { values } = parseArgs({ options: { pin: { type: "boolean" } } });
const repository = join(import.meta.dirname, "..");
const directory = execFileSync(
  "nix",
  ["build", "--no-link", "--print-out-paths", "--print-build-logs", `${repository}#build-seed`],
  { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
).trim();

const store = diskStore(join(CACHE, "store"));
const made: Record<string, { url: string; integrity: string }> = {};
for (const name of ["clang", "busybox"]) {
  const hash = await store.put(await openAsBlob(join(directory, `${name}.erofs`)));
  made[name] = {
    url: `https://github.com/tombl/distro/releases/download/seed/${name}-${hash.slice(0, 12)}.erofs`,
    integrity: `sha256-${Buffer.from(hash, "hex").toString("base64")}`,
  };
}
const wanted = JSON.stringify(pins, null, 2);
const actual = JSON.stringify(made, null, 2);
if (values.pin)
  await writeFile(join(repository, "packages/lowland/src/pkgs/lib/seed.json"), `${actual}\n`);
else if (actual !== wanted)
  throw new Error(
    `the recipes ask for another seed; run \`node scripts/seed.ts --pin\`:\n${actual}`,
  );
