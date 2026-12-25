// SPDX-License-Identifier: MIT
// Builds what serve.mjs serves: the images, and a page that boots them.
//   pnpm --filter=@lowland/site build:windows && node build.ts DIRECTORY
import {
  cpSync,
  globSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { transformSync } from "esbuild";
import { lib } from "../lowland/src/pkgs/index.ts";
import { bare } from "../../apps/site/src/display/images.ts";
import { write } from "../../scripts/build.ts";
import { write_test_repository } from "../../scripts/test-repository.ts";
import { image, repository } from "./images.ts";

const [directory, ...extra] = process.argv.slice(2);
if (!directory || extra.length) throw new Error("usage: build.ts DIRECTORY");
const out = resolve(directory);
const root = resolve(import.meta.dirname, "../..");
const site = `${root}/apps/site`;
const bridge = `${root}/apps/bridge-site`;

const script = (source: string) =>
  transformSync(readFileSync(`${site}/src/${source}`, "utf8"), { loader: "ts", format: "esm" })
    .code;

rmSync(`${out}/host`, { recursive: true, force: true });
rmSync(`${out}/relay`, { recursive: true, force: true });
mkdirSync(`${out}/host/images`, { recursive: true });
mkdirSync(`${out}/host/display`);
for (const path of globSync(`${import.meta.dirname}/host/*`))
  cpSync(path, `${out}/host/${basename(path)}`);
writeFileSync(`${out}/host/display-host.js`, script("display/host.ts"));
writeFileSync(`${out}/host/display/display.js`, script("display/display.ts"));
cpSync(`${site}/build/windows/www/window.js`, `${out}/host/window.js`);
// Use the same origin leases and response policy as the live and installed site.
cpSync(`${bridge}/client.js`, `${out}/host/client.js`);
writeFileSync(
  `${out}/host/http.js`,
  script("display/origins.ts").replace('"@lowland/bridge-site/client"', '"./client.js"'),
);
cpSync(`${bridge}/public`, `${out}/relay`, { recursive: true });
symlinkSync(relative(`${out}/host`, `${root}/packages/lowland`), `${out}/host/lowland`);

await write_test_repository(repository, `${out}/repository`);
const signed = pathToFileURL(`${out}/repository/`);
await write(lib.erofs(bare, { compression: "deflate" }), `${out}/host/images/bare.erofs`);
for (const [name, command] of [
  ["term", "terminal"],
  ["workspace", "workspace"],
  ["tiles", "tiles"],
  ["notes", "notes"],
] as const)
  await write(image(command, signed), `${out}/host/images/${name}.erofs`);
