// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { merge, tree } from "../../src/build/index.ts";
import { lib, pkgconf } from "../../src/pkgs/index.ts";
import { fixture } from "./fixture.ts";
import { boot } from "./guest.ts";

/** Build upstream's tests as consumers of the installed static library. */
export async function library(t: TestContext, pkg: lib.Package, pin: lib.Pin, pc = pkg.name) {
  const { options } = await fixture(t);
  const root = merge(lib.seed, pkgconf(), pkg, tree({ "/src": lib.source(pin) }));
  const guest = await boot(t, root, options);
  const flags = await guest.text(["pkg-config", "--static", "--cflags", "--libs", pc]);

  async function run(argv: string[]) {
    const { status, stdout, stderr } = await guest.run(argv, { cwd: "/tmp" });
    const output = new TextDecoder().decode(stdout);
    assert.ok(status.success, `${argv.join(" ")}\n${output}${new TextDecoder().decode(stderr)}`);
    return output;
  }

  async function check(inputs: string[], args: string[] = []) {
    await run(["cc", ...inputs, ...flags.trim().split(/\s+/), "-o", "/tmp/test"]);
    return run(["/tmp/test", ...args]);
  }
  return { guest, check };
}
