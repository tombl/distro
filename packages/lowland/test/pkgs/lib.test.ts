// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import * as b from "../../src/build/value.ts";
import type { Exec, Source } from "../../src/build/value.ts";
import { BUILD_ENV, Package, patch, pkg, seed, source } from "../../src/pkgs/lib/index.ts";

const root = b.tree({ "/bin/sh": b.file("sh") });
const src = b.tree({ "/configure": b.file("#!/bin/sh") });
const defaults = { version: "1", src, build: "make", root };

function trees(source: Source): readonly b.Artifact[] {
  assert.equal(source.kind, "union");
  return source.kind === "union" ? source.trees : [];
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
  const pkgs = { zlib: pkg(() => ({ name: "zlib", ...defaults })) };
  const sqlite3 = pkg(({ zlib = pkgs.zlib() }) => {
    calls++;
    return { name: "sqlite3", ...defaults, runtimeDeps: [zlib] };
  });
  assert.equal(calls, 0);
  const original = sqlite3();
  assert.ok(original instanceof Package);
  assert.ok(original instanceof b.Artifact);
  assert.ok(Object.isFrozen(original));
  assert.equal(step(original).label, "sqlite3-1");
  assert.deepEqual(original.runtimeDeps, [pkgs.zlib()]);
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

test("a package is its own output unioned with its direct runtime dependencies", () => {
  const zlib = pkg(() => ({ name: "zlib", ...defaults }));
  const xz = pkg(() => ({ name: "xz", ...defaults }));
  const libarchive = pkg(() => ({ name: "libarchive", ...defaults, runtimeDeps: [zlib(), xz()] }));
  const bsdtar = pkg(() => ({ name: "bsdtar", ...defaults, runtimeDeps: [libarchive()] }));

  assert.deepEqual(trees(libarchive().source), [libarchive().output, zlib(), xz()]);
  // Deeper dependencies come through the packages themselves.
  assert.deepEqual(trees(bsdtar().source), [bsdtar().output, libarchive()]);
  assert.deepEqual(selected(bsdtar().output), { step: step(bsdtar()), path: "/out" });
  assert.deepEqual(trees(zlib().source), [zlib().output]);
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
  const [first, dep, build, ...rest] = trees(step(libarchive()).root.source);
  assert.equal(first, root);
  assert.equal(dep, pkgconf());
  assert.deepEqual(build?.source, { kind: "tree", entries: [["/build", src]] });
  assert.deepEqual(rest, []);
  assert.equal(step(libarchive()).cwd, "/build");

  const seeded = pkg(() => ({ name: "seeded", version: "1", src, build: "make" }));
  assert.equal(trees(step(seeded()).root.source)[0], seed);
});

test("one exec installs into $out and each extra output's variable", () => {
  const zlib = pkg(() => ({ name: "zlib", ...defaults }));
  const plain = pkg(() => ({ name: "plain", ...defaults }))();
  assert.deepEqual(env(plain), { ...BUILD_ENV, out: "/out/out" });
  assert.equal(script(plain), "mkdir -p /out/out\nmake");
  assert.equal("dev" in plain, false);

  const libpng = pkg(() => ({
    name: "libpng",
    ...defaults,
    runtimeDeps: [zlib()],
    outputs: { dev: { runtimeDeps: [zlib()] }, doc: true },
  }))();
  assert.deepEqual(env(libpng), {
    ...BUILD_ENV,
    out: "/out/out",
    dev: "/out/dev",
    doc: "/out/doc",
  });
  assert.equal(script(libpng), "mkdir -p /out/out /out/dev /out/doc\nmake");

  const { dev, doc } = libpng;
  assert.ok(dev instanceof Package && doc instanceof Package);
  assert.deepEqual([dev.name, dev.version, doc.name], ["libpng-dev", "1", "libpng-doc"]);
  assert.equal(step(dev), step(libpng));
  assert.deepEqual(selected(dev.output), { step: step(libpng), path: "/dev" });
  assert.deepEqual(selected(doc.output), { step: step(libpng), path: "/doc" });
  // An extra output has only the dependencies it lists, never the main output.
  assert.deepEqual(trees(dev.source), [dev.output, zlib()]);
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
    hash: b.integrityDigest(pin.integrity),
    mode: 0o644,
  });
  assert.deepEqual(trees((unpacked.source as Exec).root.source)[0], seed);

  const fix = b.file("--- a\n+++ b\n");
  const patched = source(pin, { patches: [fix], root });
  assert.ok(patched.source.kind === "exec");
  assert.equal(patched.source.label, "patch");
  assert.deepEqual(patched, patch(source(pin, { root }), [fix], { root }));
  assert.equal(trees(patched.source.root.source)[0], root);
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
