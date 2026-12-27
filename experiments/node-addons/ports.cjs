// Lets npm packages use the native parts that Lowland ships. A project's files,
// lockfile and node_modules stay as the package manager made them.
//
// /usr/lib/node/NAME/VERSION is a package in its usual layout. It stands in for
// NAME when it isn't installed, for the package that it was built for: the one
// that its manifest has under peerDependencies.
const { existsSync, readdirSync, readFileSync } = require("node:fs");
const { createRequire, registerHooks } = require("node:module");
const { pathToFileURL } = require("node:url");

const SHIPPED = "/usr/lib/node";

// These choose from a list of processors before they ask for anything. Each edit
// adds ours after another entry. An edit that finds nothing changes nothing: the
// package then says itself that it doesn't know this processor.
const after = (text, added) => (source) => source.replace(text, `$&${added}`);
const EDITS = {
  "@biomejs/biome": { "bin/biome": after('arm64: "@biomejs/cli-linux-arm64/biome",', 'wasm32: "@biomejs/cli-linux-wasm32/biome",') },
  esbuild: Object.fromEntries(["install.js", "lib/main.js"].map((file) => [file, after('"linux x64 LE": "@esbuild/linux-x64",', '"linux wasm32 LE": "@esbuild/linux-wasm32",')])),
  rollup: { "dist/native.js": after("s390x: { base: 'linux-s390x-gnu', musl: null },", "wasm32: { base: 'linux-wasm32-musl', musl: 'linux-wasm32-musl' },") },
  turbo: { "bin/turbo": after("const availableArchs = [", "'wasm32',") },
  // It looks through the node_modules folders itself, except under Yarn.
  typescript: { "lib/getExePath.js": (source) => source.replace("if (process.versions.pnp) {", "if (true) {") },
  "@node-rs/argon2": { "index.js": napi_rs },
  "@napi-rs/canvas": { "js-binding.js": napi_rs },
  "@resvg/resvg-js": { "js-binding.js": napi_rs },
  "@rspack/binding": { "napi-binding.js": napi_rs, "binding.js": napi_rs },
  "@swc/core": { "binding.js": napi_rs },
  "@tailwindcss/oxide": { "index.js": napi_rs },
  "oxc-parser": { "src-js/bindings.js": napi_rs },
  oxlint: { "dist/bindings.js": napi_rs },
  rolldown: { "dist/shared/binding-*.mjs": napi_rs },
};

/** The loaders that napi-rs writes: does for this processor what they do for x64. */
function napi_rs(source) {
  const [, name] = /["'`]([^"'`]+)-linux-x64-musl["'`]/.exec(source) ?? [];
  const [, use, require] = /(return |nativeBinding ?= ?)(\w+)\(["'`]\.\/[^"'`]+\.linux-x64-musl\.node["'`]\)/.exec(source) ?? [];
  if (!name || !use) return source;
  const load = `${use}${require}("${name}-linux-wasm32-musl")`;
  return source
    .replace(/loadErrors\.push\(\s*(\/\*.*?\*\/ )?(new )?Error\(`Unsupported architecture on Linux: [^`]*`\),?\s*\)/, `{ try { ${load} } catch (e) { loadErrors.push(e) } }`)
    .replace(/throw new Error\(`Unsupported architecture on Linux: [^`]*`\)/, load);
}

const IN_PACKAGE = /^file:.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\/(.+)$/;
const SPECIFIER = /^((?:@[^/]+\/)?[^./:][^/:]*)(\/.*)?$/;

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      const [, name, path = ""] = SPECIFIER.exec(specifier) ?? [];
      if (!name || !existsSync(`${SHIPPED}/${name}`)) throw error;
      const [inside] = /^file:.*\/node_modules\/(@[^/]+\/)?[^/]+\//.exec(context.parentURL) ?? [];
      if (!inside) {
        error.message = `Can't tell which version of ${name} to use, as ${context.parentURL} is not in an installed package.`;
        console.error(error.message);
        throw error;
      }
      const asker = JSON.parse(readFileSync(new URL("package.json", inside), "utf8"));
      const shipped = `${SHIPPED}/${name}/${asker.version}`;
      const manifest = existsSync(shipped) && JSON.parse(readFileSync(`${shipped}/package.json`, "utf8"));
      // Another package can have the same version, and a copy of the wrong one inside.
      if (manifest?.peerDependencies?.[asker.name] !== asker.version) {
        const builds = readdirSync(`${SHIPPED}/${name}`).join(", ");
        error.message = `${name} has no build for ${asker.name} ${asker.version} on ${process.platform}/${process.arch}. There are builds for ${builds}.`;
        // Packages often catch this, and report only that a file is missing.
        console.error(error.message);
        throw error;
      }
      const file = createRequire(`${shipped}/package.json`).resolve(`.${path}`);
      return { url: pathToFileURL(file).href, shortCircuit: true };
    }
  },
  load(url, context, next) {
    const result = next(url, context);
    const [, name, path] = IN_PACKAGE.exec(url) ?? [];
    if (!name || !Object.hasOwn(EDITS, name)) return result;
    const edit = Object.entries(EDITS[name]).find(([file]) => file === path || (file.includes("*") && new RegExp(`^${file.replace(".", "\\.").replace("*", "[^/]*")}$`).test(path)))?.[1];
    return edit ? { ...result, source: edit(String(result.source)) } : result;
  },
});
