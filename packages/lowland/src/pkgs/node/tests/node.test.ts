// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { host, merge, tree } from "../../../build/index.ts";
import { busybox, lib, node } from "../../index.ts";

async function start(t: TestContext) {
  const { options } = await fixture(t);
  const file = (name: string) => host(new URL(name, import.meta.url));
  const root = merge(
    lib.install(node(), busybox()),
    tree({
      "/batteries.mjs": file("batteries.mjs"),
      "/contexts.mjs": file("contexts.mjs"),
      "/flush.cjs": file("flush.cjs"),
      "/hot.mjs": file("hot.mjs"),
      "/regexps.mjs": file("regexps.mjs"),
      "/snapshot.cjs": file("snapshot.cjs"),
      "/spawn.mjs": file("spawn.mjs"),
      "/too-large.cjs": file("too-large.cjs"),
      "/webassembly.mjs": file("webassembly.mjs"),
      "/workers.mjs": file("workers.mjs"),
      "/types.ts": file("types.ts"),
    }),
  );
  return boot(t, root, options, { cpus: 2 });
}

test("Node's libraries work: files, compression, crypto, HTTP, workers and child processes", async (t) => {
  const guest = await start(t);
  const { status, stderr } = await guest.run(["node", "/batteries.mjs"]);
  assert.equal(new TextDecoder().decode(stderr), "");
  assert.equal(status.code, 0);
});

test("starting a program leaves the environment of the process alone", async (t) => {
  const guest = await start(t);
  const { status, stderr } = await guest.run(["node", "/spawn.mjs"]);
  assert.equal(new TextDecoder().decode(stderr), "");
  assert.equal(status.code, 0);
});

test("optimized functions compute what the interpreter does", async (t) => {
  const guest = await start(t);
  const interpreted = await guest.text(["node", "--no-turbofan", "/hot.mjs"]);
  assert.match(interpreted, /^[0-9a-f]{8}\n$/);
  // V8 checks that no value shares a local with another that is still needed.
  const verify = "--turbo-verify-allocation";
  assert.equal(await guest.text(["node", verify, "/hot.mjs"]), interpreted);
});

test("functions that V8 has dropped the bytecode of can be called", async (t) => {
  const guest = await start(t);
  const flags = ["--stress-flush-code", "--no-incremental-marking"];
  const heap = ["--max-old-space-size=12", "--max-semi-space-size=1"];
  assert.equal(await guest.text(["node", ...flags, ...heap, "/flush.cjs"]), "done\n");
});

test("V8 tries only once to compile a function that is too large", async (t) => {
  const guest = await start(t);
  const flags = ["--allow-natives-syntax", "--trace-opt"];
  const log = await guest.text(["node", ...flags, "/too-large.cjs"]);
  assert.equal(log.match(/aborted optimizing .* large /g)?.length, 1, log);
});

test("Workers optimize the same functions at the same time, also when others stop", async (t) => {
  const guest = await start(t);
  const interpreted = await guest.text(["node", "--no-turbofan", "/hot.mjs"]);
  assert.equal(await guest.text(["node", "/workers.mjs"]), interpreted.repeat(3));
});

test("compiled regular expressions match what the interpreter does", async (t) => {
  const guest = await start(t);
  const run = (...flags: string[]) =>
    guest.text(["node", "--allow-natives-syntax", ...flags, "/regexps.mjs"]);
  const [sum, compiled] = (await run("--regexp-interpret-all")).trim().split(" ");
  assert.equal(compiled, "0/26");
  assert.equal(await run(), `${sum} 26/26\n`);
});

test("a program starts from a snapshot that was made after its functions were compiled", async (t) => {
  const guest = await start(t);
  await guest.sh("node --snapshot-blob /tmp/blob --build-snapshot /snapshot.cjs");
  assert.equal(await guest.text(["node", "--snapshot-blob", "/tmp/blob"]), "20000 right-left\n");
});

test("contexts that nothing refers to are freed", async (t) => {
  const guest = await start(t);
  assert.equal(await guest.text(["node", "--expose-gc", "/contexts.mjs"]), "100\n");
});

test("WebAssembly works, with fetch(), which needs it", async (t) => {
  const guest = await start(t);
  // With the flag, V8 frees functions as soon as it can, on any thread.
  for (const flags of [[], ["--stress-wasm-code-gc"]]) {
    const { status, stderr } = await guest.run(["node", ...flags, "/webassembly.mjs"]);
    assert.equal(new TextDecoder().decode(stderr), "");
    assert.equal(status.code, 0);
  }
});

test("a TypeScript file runs", async (t) => {
  const guest = await start(t);
  assert.equal(await guest.text(["node", "/types.ts"]), "hello types\n");
});

test("Intl knows more languages than English", async (t) => {
  const guest = await start(t);
  const script =
    'new Intl.NumberFormat("de").format(1234.5) + new Date(0).toLocaleDateString("fr", { month: "long", timeZone: "UTC" })';
  assert.equal(await guest.text(["node", "-p", script]), "1.234,5janvier\n");
});

test("npm packs a package and installs it", async (t) => {
  const guest = await start(t);
  await guest.sh(`
    mkdir -p /tmp/dep /tmp/app
    cd /tmp/dep
    echo '{"name":"dep","version":"1.0.0","main":"dep.js"}' > package.json
    echo 'module.exports = "from dep"' > dep.js
    npm pack --silent
    cd /tmp/app
    echo '{"name":"app","version":"1.0.0"}' > package.json
    npm install --offline --silent /tmp/dep/dep-1.0.0.tgz`);
  assert.equal(
    await guest.text(["sh", "-c", "cd /tmp/app && node -p 'require(\"dep\")'"]),
    "from dep\n",
  );
});
