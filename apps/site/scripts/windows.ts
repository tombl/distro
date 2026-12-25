// SPDX-License-Identifier: MIT
// Build the browser side of the guest applications:
//   node scripts/windows.ts <directory>
// Each app gets a page with its scripts and styles inlined, so it can serve
// its own assets when embedded under another guest origin.
import { build, type BuildOptions } from "esbuild";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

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
    // Reject a top-level await in anything that isn't wrapped by framed().
    supported: { "top-level-await": false },
    logLevel: "warning",
    ...options,
  });
// Safari 26 freezes the whole page if a frame is removed during a top-level
// await, so run each page's bundled script in an async function.
async function framed(entry: string, options: BuildOptions = {}) {
  const { text, inputs } = await bundle(entry, { supported: {}, ...options });
  return { text: `(async () => {\n${text}})();\n`, inputs };
}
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
const styles: Record<string, string> = {
  "theme.css": theme,
  "icons.css": icons,
  "source.css": await css("lib/source.css"),
  "table.css": await css("lib/table.css"),
  "return.css": await css("terminal/return.css"),
  "syntax.css": read("lib/syntax.css"),
  "xterm.css": read(modules + "/@xterm/xterm/css/xterm.css"),
};

// Include the notices for only the packages in a bundle.
function notices(inputs: string[]) {
  const packages = new Set<string>();
  for (const path of inputs) {
    if (!path.includes("node_modules/")) continue;
    let dir = dirname(resolve(root, path));
    while (!existsSync(dir + "/package.json")) dir = dirname(dir);
    packages.add(dir);
  }
  return [...packages]
    .sort()
    .map((dir) => {
      const { name, version } = JSON.parse(read(dir + "/package.json"));
      return `${name} ${version}\n${read(dir + "/LICENSE")}\n`;
    })
    .join("");
}

function license(name: string, file: string, dir: string) {
  cpSync(`${modules}/${file}`, `${out}/${dir}/LICENSE.${name}`);
}

for (const app of [
  "edit",
  "files",
  "installer",
  "packages",
  "pick",
  "plot",
  "preview",
  "processes",
  "terminal",
]) {
  // Preview loads its CodeMirror reader on demand.
  const script = await framed(`${app}/${app}.ts`, { external: ["./reader.js"] });
  // Replace the comment line naming each asset. An HTML parser treats
  // "<!--" inside a script specially, even in a string or regular expression.
  const page = read(app + "/index.html").replace(
    /^ *(?:\/\* (\S+\.css) \*\/|\/\/ (\S+\.js))\n/gm,
    (_, style?: string) => {
      if (!style) return script.text.replaceAll("<!--", "\\x3C!--");
      if (!(style in styles)) throw Error(`${app}: unknown stylesheet ${style}`);
      return styles[style]!;
    },
  );
  mkdirSync(`${out}/${app}`, { recursive: true });
  writeFileSync(`${out}/${app}/index.html`, page);
  license("phosphor", "@phosphor-icons/core/LICENSE", app);
  if (app === "edit") writeFileSync(`${out}/edit/LICENSES`, notices(script.inputs));
}

const reader = await bundle("preview/reader.ts");
writeFileSync(`${out}/preview/reader.js`, reader.text);
writeFileSync(`${out}/preview/LICENSES`, notices(reader.inputs));
license("marked", "marked/LICENSE.md", "preview");
license("d3-dsv", "d3-dsv/LICENSE", "preview");
license("xterm", "@xterm/xterm/LICENSE", "terminal");
license("fit", "@xterm/addon-fit/LICENSE", "terminal");
license("search", "@xterm/addon-search/LICENSE", "terminal");
license("web-links", "@xterm/addon-web-links/LICENSE", "terminal");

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

const workspace = await framed("workspace/workspace.ts");
mkdirSync(out + "/workspace", { recursive: true });
writeFileSync(out + "/workspace/workspace.js", workspace.text);
cpSync(root + "/workspace/index.html", out + "/workspace/index.html");
writeFileSync(out + "/workspace/workspace.css", theme + icons + read("workspace/workspace.css"));
