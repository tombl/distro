// SPDX-License-Identifier: MIT
// Build the browser side of the guest applications:
//   node scripts/windows.ts <directory>
import { build, type BuildOptions } from "esbuild";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const [directory] = process.argv.slice(2);
if (!directory) throw Error("usage: node scripts/windows.ts <directory>");
const out = resolve(directory);
const root = resolve(import.meta.dirname, "../src/windows");
const modules = resolve(import.meta.dirname, "../node_modules");

const read = (path: string) => readFileSync(resolve(root, path), "utf8");
const esbuild = (options: BuildOptions) =>
  build({
    absWorkingDir: root,
    format: "esm",
    // The checkout's compiler settings don't apply to these bundles.
    tsconfigRaw: {},
    // Safari 26 freezes the whole page if a frame is removed during one.
    supported: { "top-level-await": false },
    logLevel: "warning",
    ...options,
  });
async function bundle(entry: string, options: BuildOptions = {}) {
  const { outputFiles, metafile } = await esbuild({
    entryPoints: [entry],
    bundle: true,
    minify: true,
    write: false,
    metafile: true,
    ...options,
  });
  return { text: outputFiles![0]!.text, inputs: Object.keys(metafile!.inputs) };
}

// Only referenced SVGs enter the image.
const css = async (path: string) => (await bundle(path, { loader: { ".svg": "dataurl" } })).text;
const icons = await css("icons.css");
const theme =
  ["theme.css", "lib/rows.css", "lib/menu.css"].map(read).join("") + (await css("palette.css"));

function license(name: string, file: string, dir: string) {
  cpSync(`${modules}/${file}`, `${out}/${dir}/LICENSE.${name}`);
}

// Modules and styles that guest pages import from the workspace's origin.
const www = out + "/www";
await esbuild({
  entryPoints: ["window.ts"],
  bundle: true,
  external: ["../display/display.js"],
  outdir: www,
});
await esbuild({ entryPoints: ["../display/display.ts"], outdir: www + "/display" });
await esbuild({
  entryPoints: [
    "palette.ts",
    "icons.ts",
    "lib/listbox.ts",
    "lib/table.ts",
    "lib/menu.ts",
    "lib/inline.ts",
  ],
  outbase: root,
  outdir: www,
});
writeFileSync(www + "/theme.css", theme);
writeFileSync(www + "/icons.css", icons);
license("phosphor", "@phosphor-icons/core/LICENSE", "www");
