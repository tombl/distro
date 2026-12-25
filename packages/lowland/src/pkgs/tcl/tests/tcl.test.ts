// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { host, tree } from "../../../build/index.ts";
import { busybox, lib, tcl } from "../../index.ts";

async function run(t: test.TestContext, script: string) {
  const { options } = await fixture(t);
  // exec runs the programs the tests start.
  const root = lib.pkg(() => ({
    name: "tcl-test",
    version: "0",
    output: tree({ "/test.tcl": host(new URL(`./${script}`, import.meta.url)) }),
    runtimeDeps: [busybox(), tcl()],
  }))();
  const guest = await boot(t, root, options);
  const output = await guest.text(["env", `TCL_WANT=${tcl().version}`, "tclsh", "/test.tcl"]);
  const lines = output.trimEnd().split("\n");
  for (const line of lines) t.diagnostic(line);
  assert.deepEqual(
    lines.filter((line) => !line.startsWith("ok ")),
    ["done"],
  );
}

test("tcl's language and library work", (t) => run(t, "core.tcl"));
test("tcl starts programs every way it can", (t) => run(t, "processes.tcl"));

test("tcllib passes its own tests of six modules", async (t) => {
  const { options } = await fixture(t);
  const tcllib = lib.source({
    url: "https://core.tcl-lang.org/tcllib/uv/tcllib-2.0.tar.xz",
    integrity: "sha256-ZCwsZ5yQF6tv3tAzJOTOm19Ckkc7YlIOgqrOu2PAziA=",
  });
  const root = lib.pkg(() => ({
    name: "tcllib-test",
    version: "2.0",
    output: tree({ "/tcllib": tcllib }),
    runtimeDeps: [busybox(), tcl()],
  }))();
  const guest = await boot(t, root, options);
  for (const module of ["json", "csv", "md5", "sha1", "struct", "textutil"])
    await t.test(module, async (t) => {
      // sak starts a tclsh for each module, and reads its results from a pipe.
      const report = await guest.sh(`cd /tcllib; tclsh sak.tcl test run ${module} 2>&1`);
      const counts = /Passed +(\d+)[^]*Skipped +(\d+)[^]*Failed +(\d+)/.exec(report);
      assert.ok(counts, report);
      t.diagnostic(`${counts[1]} passed, ${counts[2]} skipped`);
      assert.ok(Number(counts[1]) > 0 && counts[3] === "0", report);
    });
});
