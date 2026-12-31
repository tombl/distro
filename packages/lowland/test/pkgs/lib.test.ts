// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { build, memoryStore } from "../../src/build/index.ts";
import * as b from "../../src/build/value.ts";
import type { Exec, Source } from "../../src/build/value.ts";
import * as pkgs from "../../src/pkgs/index.ts";
import { make } from "../../src/pkgs/make/build.ts";
import gnu_patch from "../../src/pkgs/patch/recipe.ts";
import {
  BUILD_ENV,
  install,
  Package,
  patch,
  pkg,
  type PackageOptions,
  seed,
  shell,
  source,
  stdenv,
} from "../../src/pkgs/lib/index.ts";

const root = b.tree({ "/bin/sh": b.file("sh") });
const src = b.tree({ "/configure": b.file("#!/bin/sh") });
const defaults = { version: "1", src, build: "make", root };

function trees(source: Source, kind: "union" | "merge" = "union"): readonly b.Artifact[] {
  assert.ok(source.kind === kind, source.kind);
  return source.trees;
}

/** What a build runs on, and what its recipe adds to that. */
function build_root(pkg: Package) {
  const [base, added] = trees(step(pkg).root.source, "merge");
  const [deps, files] = trees(added!.source);
  assert.ok(files?.source.kind === "tree");
  return { base, deps: trees(deps!.source), files: new Map(files.source.entries) };
}

function selected(artifact: b.Artifact): { step: Exec; path: string } {
  const { source } = artifact;
  assert.ok(source.kind === "select" && source.tree.source.kind === "exec");
  return { step: source.tree.source, path: source.path };
}

const step = (pkg: Package) => selected(pkg.output).step;
const env = (pkg: Package) => Object.fromEntries(step(pkg).env);
const script = (pkg: Package) => step(pkg).argv.at(-1);

test("pkg requires a function, even in JavaScript", () => {
  // @ts-expect-error A package definition must be lazy.
  assert.throws(() => pkg({ name: "zlib", ...defaults }), /recipe function/);
});

test("default calls share one package and overrides leave it unchanged", () => {
  let calls = 0;
  const recipes = { zlib: pkg(() => ({ name: "zlib", ...defaults })) };
  const sqlite3 = pkg(({ zlib = recipes.zlib() }) => {
    calls++;
    return { name: "sqlite3", ...defaults, runtimeDeps: [zlib] };
  });
  assert.equal(calls, 0);
  const original = sqlite3();
  assert.ok(original instanceof Package);
  assert.ok(original instanceof b.Artifact);
  assert.ok(Object.isFrozen(original));
  assert.equal(step(original).label, "sqlite3-1");
  assert.deepEqual(original.runtimeDeps, [recipes.zlib()]);
  assert.equal(sqlite3(), original);
  assert.equal(calls, 1);

  const overrides = { zlib: pkg(() => ({ name: "custom-zlib", ...defaults }))() };
  const custom = sqlite3(overrides);
  assert.deepEqual(custom.runtimeDeps, [overrides.zlib]);
  assert.notEqual(sqlite3(overrides), custom);
  assert.notEqual(sqlite3({}), original);
  assert.equal(sqlite3(), original);
  assert.equal(calls, 4);
});

test("recipes anywhere declare their own dependencies, and can be overridden", () => {
  // Two packages in another project. Nothing here knows them.
  const codec = pkg(({ zlib = pkgs.zlib() }) => ({
    name: "codec",
    ...defaults,
    outputs: { dev: { runtimeDeps: [zlib] } },
  }));
  const player = pkg(({ codec: library = codec(), less = pkgs.less() }) => ({
    name: "player",
    ...defaults,
    buildDeps: [library.dev],
    runtimeDeps: [less],
  }));
  assert.deepEqual(player().runtimeDeps, [pkgs.less()]);
  assert.deepEqual(build_root(player()).deps, [codec().dev.output, pkgs.zlib().output]);

  const patched = pkgs.zlib({ env: { CFLAGS: "-O3" } });
  const custom = player({ codec: codec({ zlib: patched }) });
  assert.deepEqual(custom.runtimeDeps, [pkgs.less()]);
  assert.equal(build_root(custom).deps[1], patched.output);
  assert.equal(build_root(player()).deps[1], pkgs.zlib().output);
});

test("a package's files can't be under a directory that is a link", () => {
  const install_at = (path: string) =>
    pkg(() => ({ name: "x", version: "1", output: b.tree({ [path]: b.file("") }) }))();
  for (const path of ["/bin/x", "/sbin/x", "/lib/x.a", "/usr/sbin/x"])
    assert.throws(() => install_at(path), new RegExp(`x: ${path} should be in /usr/bin`));
  install_at("/usr/bin/x");
  install_at("/usr/lib/x.a");
});

test("a package is its own output unioned with those of its runtime closure", () => {
  const zlib = pkg(() => ({ name: "zlib", ...defaults }));
  const xz = pkg(() => ({ name: "xz", ...defaults }));
  const libarchive = pkg(() => ({ name: "libarchive", ...defaults, runtimeDeps: [zlib(), xz()] }));
  const bsdtar = pkg(() => ({
    name: "bsdtar",
    ...defaults,
    runtimeDeps: [libarchive(), zlib()],
  }));

  const closure = [libarchive().output, zlib().output, xz().output];
  assert.deepEqual(trees(libarchive().source), closure);
  assert.deepEqual(trees(bsdtar().source), [bsdtar().output, ...closure]);
  assert.deepEqual(selected(bsdtar().output), { step: step(bsdtar()), path: "/out" });
  assert.deepEqual(trees(zlib().source), [zlib().output]);
});

test("a package's files win over those of the packages it replaces", () => {
  const busybox = pkg(() => ({ name: "busybox", ...defaults }));
  const coreutils = pkg(() => ({
    name: "coreutils",
    ...defaults,
    apk: { replaces: ["busybox<2"] },
  }));
  const util_linux = pkg(() => ({
    name: "util-linux",
    ...defaults,
    runtimeDeps: [busybox()],
    apk: { replaces: ["busybox", "coreutils"] },
  }));
  const data = pkg(() => ({ name: "data", ...defaults }));
  const layers = (tree: b.Artifact) =>
    trees(tree.source, "merge").map((layer) => trees(layer.source));

  assert.deepEqual(layers(util_linux()), [[busybox().output], [util_linux().output]]);
  const expected = [
    new Set([busybox().output, data().output]),
    new Set([coreutils().output]),
    new Set([util_linux().output]),
  ];
  const packages = [util_linux(), data(), busybox(), coreutils()];
  for (const order of [packages, packages.toReversed()])
    assert.deepEqual(
      // Checks for conflicts come before the layers.
      layers(install(...order))
        .slice(-3)
        .map((layer) => new Set(layer)),
      expected,
    );

  // A replaced package that isn't there changes nothing.
  assert.deepEqual(trees(coreutils().source), [coreutils().output]);
  const other = pkg(() => ({ name: "busybox", ...defaults, apk: { replaces: ["coreutils"] } }));
  assert.throws(() => install(coreutils(), other()), /packages replace each other/);
});

/** A package of these files, each with its text. */
const files_of = (
  name: string,
  files: Record<string, string>,
  { version = "1", ...rest }: Partial<PackageOptions> = {},
) =>
  pkg(() => ({
    ...(rest as object),
    name,
    version,
    output: b.tree(
      Object.fromEntries(Object.entries(files).map(([path, text]) => [path, b.file(text)])),
    ),
  }))();

test("a package only hides files of the packages it replaces", async () => {
  const store = memoryStore();
  const x = async (...packages: Package[]) =>
    (await (await build(install(...packages), { store })).read("/x")).text();
  const replaces = (...names: string[]) => ({ apk: { replaces: names } });
  const base = files_of("base", { "/x": "base", "/b": "b" });
  const other = files_of("other", { "/x": "other" });
  const app = files_of("app", { "/x": "app" }, replaces("base"));
  assert.equal(await x(base, app), "app");
  for (const order of [
    [base, other, app],
    [app, other, base],
  ])
    await assert.rejects(x(...order), /conflicting entries at \/x\n/);

  // Nor those of a package that is itself replaced, or that replaces another.
  const top = files_of("top", { "/x": "top" }, replaces("base", "app"));
  assert.equal(await x(base, app, top), "top");
  const tool = files_of("tool", { "/x": "tool" }, replaces("base"));
  await assert.rejects(x(base, app, tool, top), /conflicting entries at \/x\n/);
  const wide = files_of("wide", { "/x": "wide" }, replaces("base", "app", "tool"));
  await assert.rejects(x(base, app, top, wide), /conflicting entries at \/x\n/);
  // A third package that hides one of the two leaves the conflict there.
  const unrelated = replaces("unrelated");
  const second = files_of("second", { "/x": "second" }, unrelated);
  const third = files_of("third", { "/x": "second" }, replaces("other"));
  const rest = files_of("unrelated", {});
  await assert.rejects(x(other, second, rest), /conflicting entries at \/x\n/);
  await assert.rejects(x(other, second, rest, third), /conflicting entries at \/x\n/);
  // Files they agree on are no conflict.
  const same = files_of("same", { "/x": "app" });
  assert.equal(await x(files_of("base", { "/b": "b" }), same, app), "app");
});

test("replaces applies to the versions it names, ordered as apk orders them", async () => {
  const store = memoryStore();
  const replaced = async (version: string, constraint: string, revision?: number) => {
    const base = files_of("base", { "/x": "base" }, { version, apk: { revision } });
    const app = files_of("app", { "/x": "app" }, { apk: { replaces: [`base${constraint}`] } });
    const result = build(install(base, app), { store });
    return result.then(
      () => true,
      (error: Error) => (/conflicting entries/.test(error.message) ? false : Promise.reject(error)),
    );
  };
  for (const [version, constraint, revision] of [
    ["1.9", "<2"],
    ["1.9", "<1.10"],
    ["1.10", ">1.9"],
    ["1.10", "<=1.10-r0"],
    ["1.10", "<1.10-r3", 2],
    ["1.10", ">=1.10"],
    ["1.10", "=1.10-r2", 2],
  ] as const)
    assert.ok(await replaced(version, constraint, revision), `${version} ${constraint}`);
  for (const [version, constraint, revision] of [
    ["3", "<2"],
    ["2", "<2"],
    ["1.10", "<1.9"],
    // apk's versions have a revision, so none is equal to one without.
    ["1.10", "=1.10"],
    ["1.10", "<1.10-r2", 2],
  ] as const)
    assert.ok(!(await replaced(version, constraint, revision)), `${version} ${constraint}`);
  await assert.rejects(replaced("1", "~1"), /app: cannot check base~1/);
  await assert.rejects(replaced("1_beta", "<2"), /cannot compare the version 1_beta-r0/);
});

test("packages that share an output each bring what they need", async () => {
  const store = memoryStore();
  const nothing = b.tree({});
  const [one, two] = ["one", "two"].map((name) =>
    pkg(() => ({
      name,
      version: "1",
      output: nothing,
      runtimeDeps: [files_of(`${name}-data`, { [`/${name}`]: name })],
    }))(),
  ) as [Package, Package];
  const { hash } = await build(install(one, two), { store });
  assert.equal((await build(install(two, one), { store })).hash, hash);
  const expected = b.tree({ "/one": b.file("one"), "/two": b.file("two") });
  assert.equal((await build(expected, { store })).hash, hash);
});

test("the build root is the root, build dependencies and the source, and nothing else", () => {
  const zlib = pkg(() => ({ name: "zlib", ...defaults }));
  const pkgconf = pkg(() => ({ name: "pkgconf", ...defaults }));
  const libarchive = pkg(() => ({
    name: "libarchive",
    ...defaults,
    buildDeps: [pkgconf()],
    runtimeDeps: [zlib()],
  }));
  const { base, deps, files } = build_root(libarchive());
  assert.equal(base, root);
  assert.deepEqual(deps, [pkgconf().output]);
  assert.deepEqual([...files.keys()], ["/build", "/etc/config.site"]);
  assert.equal(files.get("/build"), src);
  assert.equal(step(libarchive()).cwd, "/build");
});

test("packages build on the seed and make, which needs only the seed", () => {
  const plain = pkg(() => ({ name: "plain", version: "1", src, build: "make" }));
  assert.deepEqual(build_root(plain()).base, stdenv());
  assert.deepEqual(trees(stdenv().source, "merge"), [seed, make().output]);
  assert.equal(build_root(make()).base, seed);
});

test("maxMemory replaces the platform's limit in the compiler's configuration", () => {
  const linked = (bytes: number) => pkg(() => ({ name: "x", ...defaults, maxMemory: bytes }))();
  const [base, changes] = trees(build_root(linked(1024 ** 3)).base!.source, "merge");
  assert.equal(base, root);
  assert.ok(changes?.source.kind === "tree");
  const config = new Map(changes.source.entries).get("/usr/bin/wasm32-unknown-linux-musl.cfg");
  assert.ok(config?.source.kind === "file" && config.source.data instanceof Uint8Array);
  assert.equal(new TextDecoder().decode(config.source.data), "$-Wl,--max-memory=1073741824\n");
  for (const wrong of [0, -65536, 1000, 2 ** 32 + 65536, NaN])
    assert.throws(() => linked(wrong), /maxMemory must be a multiple of 64 KiB/);
});

test("one exec installs into $out and each extra output's variable", () => {
  const zlib = pkg(() => ({ name: "zlib", ...defaults }));
  const plain = pkg(() => ({ name: "plain", ...defaults }))();
  const default_env = { ...BUILD_ENV, CONFIG_SITE: "/etc/config.site" };
  assert.deepEqual(env(plain), { ...default_env, out: "/out/out" });
  assert.match(script(plain)!, /^mkdir -p \/out\/out\nmake\n/);
  assert.equal("dev" in plain, false);

  const libpng = pkg(() => ({
    name: "libpng",
    ...defaults,
    runtimeDeps: [zlib()],
    outputs: { dev: { runtimeDeps: [zlib()] }, doc: true },
  }))();
  assert.deepEqual(env(libpng), {
    ...default_env,
    out: "/out/out",
    dev: "/out/dev",
    doc: "/out/doc",
  });
  assert.match(script(libpng)!, /^mkdir -p \/out\/out \/out\/dev \/out\/doc\nmake\n/);

  const { dev, doc } = libpng;
  assert.ok(dev instanceof Package && doc instanceof Package);
  assert.deepEqual([dev.name, dev.version, doc.name], ["libpng-dev", "1", "libpng-doc"]);
  assert.equal(step(dev), step(libpng));
  assert.deepEqual(selected(dev.output), { step: step(libpng), path: "/dev" });
  assert.deepEqual(selected(doc.output), { step: step(libpng), path: "/doc" });
  // An extra output has only the dependencies it lists, never the main output.
  assert.deepEqual(trees(dev.source), [dev.output, zlib().output]);
  assert.deepEqual(trees(doc.source), [doc.output]);
  assert.equal("dev" in dev, false);
  assert.deepEqual(
    Object.keys(libpng).filter((key) => key === "dev" || key === "doc"),
    ["dev", "doc"],
  );
});

const cache = (name: string) => ({
  env: { CCACHE_DIR: "/cache/ccache" },
  caches: { "/cache/ccache": name },
});

test("a cache helper receives the package name and configures the step", () => {
  const lua = pkg(() => ({ name: "lua", ...defaults, cache }));
  assert.deepEqual(step(lua()).caches, [["/cache/ccache", "lua"]]);
  assert.equal(env(lua()).CCACHE_DIR, "/cache/ccache");
  const plain = pkg(() => ({ name: "lua", ...defaults }));
  assert.deepEqual(step(plain()).caches, []);
  assert.equal(env(plain()).CCACHE_DIR, undefined);
});

test("env can override defaults but cannot replace output and cache paths", () => {
  const make = (options: object) => pkg(() => ({ name: "x", ...defaults, ...options }))();
  assert.equal(env(make({ env: { CFLAGS: "-O2" } })).CFLAGS, "-O2");
  assert.throws(() => make({ env: { out: "/elsewhere" } }), /env cannot set out/);
  assert.equal(env(make({ env: { PATH: "/bin" } })).PATH, "/bin");
  assert.equal(env(make({ env: { CONFIG_SITE: "" } })).CONFIG_SITE, "");
  assert.throws(() => make({ outputs: { PATH: true } }), /conflicts with the build environment/);
  assert.throws(() => make({ outputs: { dev: true }, env: { dev: "/tmp" } }), /env cannot set dev/);
  assert.throws(() => make({ cache, env: { CCACHE_DIR: "/tmp" } }), /env cannot set CCACHE_DIR/);
  assert.equal(env(make({ env: { CCACHE_DIR: "/tmp" } })).CCACHE_DIR, "/tmp");
});

test("outputs are true or options, and never collide with package properties", () => {
  // Plain JavaScript, as a recipe module may be.
  const make = (outputs: unknown) => pkg(() => ({ name: "x", ...defaults, outputs }) as never)();
  assert.throws(() => make({ dev: false }), /outputs\.dev must be true or an object/);
  assert.throws(() => make({ dev: "yes" }), /outputs\.dev must be true or an object/);
  assert.throws(() => make({ dev: { runtimeDep: [] } }), /outputs\.dev has no option runtimeDep/);
  assert.throws(
    () => make({ dev: { runtimeDeps: [root] } }),
    /outputs\.dev\.runtimeDeps must be an array of packages/,
  );
  assert.throws(() => make({ out: true }), /invalid output name "out"/);
  assert.throws(() => make({ "dev-docs": true }), /invalid output name "dev-docs"/);
  assert.throws(() => make({ "../etc": true }), /invalid output name/);
  for (const key of [
    "name",
    "version",
    "output",
    "runtimeDeps",
    "source",
    "constructor",
    "toString",
    "__proto__",
  ]) {
    assert.throws(() => make(JSON.parse(`{"${key}": true}`)), /a Package property/, key);
  }
});

test("recipes are checked in JavaScript too", () => {
  const make = (options: object) => pkg(() => ({ name: "x", ...defaults, ...options }) as never)();
  assert.throws(() => pkg(() => null as never)(), /returns its options/);
  assert.throws(() => make({ name: "" }), /needs a name/);
  assert.throws(() => make({ version: 1 }), /needs a version string/);
  assert.throws(() => make({ runtimeDep: [] }), /x has no option runtimeDep/);
  assert.throws(() => make({ src: "./src" }), /x needs a src: .* such as lib.source/);
  assert.throws(() => make({ src: undefined }), /x needs a src: .* such as lib.source/);
  assert.throws(() => make({ build: ["make"] }), /build must be a shell script/);
  assert.throws(() => make({ buildDeps: [root] }), /buildDeps must be an array of packages/);
  assert.throws(() => make({ runtimeDeps: root }), /runtimeDeps must be an array of packages/);
});

const pin = {
  url: "https://example.org/zlib-1.3.1.tar.gz",
  integrity: "sha256-mpOyt9/ax3zrpaVYpYDnRmfdb+3kWFuR7vtg8Dty3yM=",
  version: "1.3.1",
};

function fetched(unpacked: b.Artifact) {
  assert.ok(unpacked.source.kind === "exec");
  assert.equal(unpacked.source.label, "unpack");
  const [, placed] = trees(unpacked.source.root.source);
  assert.ok(placed?.source.kind === "tree");
  const [[path, archive]] = placed.source.entries as [[string, b.Artifact]];
  assert.equal(path, "/src.archive");
  return archive.source;
}

test("source fetches, unpacks and patches a pin", () => {
  const unpacked = source(pin);
  assert.deepEqual(fetched(unpacked), {
    kind: "fetch",
    url: new URL(pin.url),
    hash: b.integrity_digest(pin.integrity),
    mode: 0o644,
  });
  assert.equal(trees((unpacked.source as Exec).root.source)[0], shell);

  const fix = b.file("--- a\n+++ b\n");
  const patched = source(pin, { patches: [fix], root });
  assert.ok(patched.source.kind === "exec");
  assert.equal(patched.source.label, "patch");
  assert.deepEqual(patched, patch(source(pin, { root }), [fix], { root }));
  assert.equal(trees(patched.source.root.source, "merge")[0], root);

  const defaulted = source(pin, { patches: [fix] });
  assert.ok(defaulted.source.kind === "exec");
  const [tools] = trees(defaulted.source.root.source, "merge");
  assert.deepEqual(trees(tools!.source, "merge"), [shell, gnu_patch()]);
});

test("a pin's version and update metadata are not part of the source's identity", () => {
  const bumped = {
    ...pin,
    version: "1.3.1-renamed",
    update: { github: "madler/zlib", tags: "^v" },
  };
  assert.deepEqual(source(bumped), source(pin));
  assert.notDeepEqual(
    source({ ...pin, integrity: "sha256-dVgr9Votlm/osopP3GE3gSCoU2fBxRBy0zRuq1QGuMc=" }),
    source(pin),
  );
  // @ts-expect-error A pin needs its integrity.
  assert.throws(() => source({ url: pin.url }), /takes a pin/);
  assert.throws(() => source({ ...pin, integrity: "md5-abc" }), /sha256 integrity/);
});
