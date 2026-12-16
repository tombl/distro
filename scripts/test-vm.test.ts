import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { globSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { suiteAsset, testSuites } from "./test-assets.ts";

const repository = dirname(dirname(fileURLToPath(import.meta.url)));
const cli = join(repository, "scripts/test-vm.ts");

function testVm(args: string[], env: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: repository,
    encoding: "utf8",
    env: { ...process.env, LOWLAND_TEST_ASSETS: "", ...env },
    timeout: 30_000,
  });
}

async function scratch() {
  const path = await mkdtemp(join(tmpdir(), "test-vm-"));
  return { path, [Symbol.asyncDispose]: () => rm(path, { recursive: true, force: true }) };
}

test("every suite names existing tests and at least one asset", () => {
  const suites = testSuites();
  assert.ok(Object.keys(suites).length > 0);
  for (const [name, suite] of Object.entries(suites)) {
    assert.ok(suite.description, `${name} has no description`);
    assert.ok(suite.tests.length > 0, `${name} has no tests`);
    assert.ok(suite.assets.length > 0, `${name} has no assets`);
    for (const file of suite.tests) {
      assert.ok(globSync(file, { cwd: repository }).length > 0, `${name}: ${file} does not exist`);
    }
  }
});

test("lists the suites for CI", () => {
  const child = testVm(["list"]);
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), Object.keys(testSuites()));
});

test("a suite reads only the assets it declares", async () => {
  await using directory = await scratch();
  const previous = process.env.LOWLAND_TEST_ASSETS;
  process.env.LOWLAND_TEST_ASSETS = directory.path;
  try {
    await assert.rejects(suiteAsset("basic-init", "go-programs.erofs"), /without listing it/);
    await assert.rejects(suiteAsset("no-such-suite", "boot.cpio"), /no suite named/);
    await assert.rejects(suiteAsset("basic-init", "boot.cpio"), /boot\.cpio is missing/);
    await writeFile(join(directory.path, "boot.cpio"), "");
    assert.equal(await suiteAsset("basic-init", "boot.cpio"), join(directory.path, "boot.cpio"));
  } finally {
    if (previous === undefined) delete process.env.LOWLAND_TEST_ASSETS;
    else process.env.LOWLAND_TEST_ASSETS = previous;
  }
});

test("refuses downloaded fixtures that are missing or changed", async () => {
  await using directory = await scratch();
  const missing = testVm(["--fixtures", directory.path, "basic-init"]);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /boot\.cpio \(suite basic-init\) is missing/);

  const { assets } = testSuites()["basic-init"]!;
  const manifest: Record<string, { size: number; sha256: string }> = {};
  for (const name of assets) {
    await writeFile(join(directory.path, name), name);
    manifest[name] = {
      size: name.length,
      sha256: createHash("sha256").update(name).digest("hex"),
    };
  }
  await writeFile(join(directory.path, assets[0]!), "tampered");
  await writeFile(
    join(directory.path, "manifest.json"),
    JSON.stringify({ suites: ["basic-init"], assets: manifest }),
  );
  const changed = testVm(["--fixtures", directory.path, "basic-init"]);
  assert.notEqual(changed.status, 0);
  assert.match(changed.stderr, new RegExp(`${assets[0]} does not match`));
  assert.doesNotMatch(changed.stderr, new RegExp(`${assets[1]} does not match`));
});

test("rejects unknown suites before building anything", () => {
  const child = testVm(["no-such-suite"]);
  assert.notEqual(child.status, 0);
  assert.match(child.stderr, /no suite named no-such-suite/);
});

test("export leaves an existing fixture directory alone", async () => {
  await using directory = await scratch();
  const old = join(directory.path, "boot.cpio");
  await writeFile(old, "keep");
  const result = testVm(["export", directory.path, "basic-init"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /empty directory/);
  assert.equal(await readFile(old, "utf8"), "keep");
});
