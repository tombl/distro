import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

for (const version of [undefined, 123, "1.2.3"]) {
  test(`packing a workspace dependency with version ${JSON.stringify(version)}`, () => {
    using workspace = mkdtempDisposableSync(join(tmpdir(), "pack-test-"));
    const cwd = workspace.path;
    writeFileSync(join(cwd, "pnpm-workspace.yaml"), "packages:\n  - app\n  - lib\n");
    mkdirSync(join(cwd, "app"));
    mkdirSync(join(cwd, "lib"));
    writeFileSync(
      join(cwd, "app/package.json"),
      JSON.stringify({ name: "app", version: "1.0.0", dependencies: { lib: "workspace:^" } }),
    );
    writeFileSync(join(cwd, "lib/package.json"), JSON.stringify({ name: "lib", version }));

    const pack = join(import.meta.dirname, "pack-package.mjs");
    const result = spawnSync(process.execPath, [pack, "app", "--out", "app.tgz"], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, TMPDIR: cwd, npm_config_offline: "true" },
    });
    if (typeof version !== "string") {
      assert.equal(result.status, 1);
      assert.match(result.stderr, /pack-package: lib has no string version/);
    } else {
      assert.equal(result.status, 0, result.stderr);
      const manifest = spawnSync("tar", ["-xOzf", "app.tgz", "package/package.json"], {
        cwd,
        encoding: "utf8",
      });
      assert.equal(manifest.status, 0, manifest.stderr);
      assert.equal(JSON.parse(manifest.stdout).dependencies.lib, "^1.2.3");
    }
  });
}
