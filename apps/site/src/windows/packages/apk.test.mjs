// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import { bytes, names, packages, reader, reason, size, steps } from "./apk.ts";

const installed = ["installed"];

test("an update keeps the installed version and describes the new one", () => {
  const all = packages(
    [
      { name: "jq", version: "1.6-r0", description: "old", "installed-size": 3, status: installed },
      { name: "jq", version: "1.7-r0", description: "Filter JSON", "installed-size": 2451989 },
      { name: "mine", version: "1-r0", description: "Local", "installed-size": 3, status: installed },
      { name: "less", version: "668-r0", description: "less", "installed-size": 485930 },
    ],
    [{ name: "jq", version: "1.7-r0" }],
  );
  assert.deepEqual(all.get("jq"), {
    name: "jq",
    installed: "1.6-r0",
    version: "1.7-r0",
    description: "Filter JSON",
    size: 2451989,
    update: true,
  });
  assert.equal(all.get("mine").update, false);
  assert.equal(all.get("less").installed, undefined);
  assert.equal(all.get("less").description, "");
});

test("a repository's other version is not an update by itself", () => {
  const entries = [
    { name: "a", version: "2-r0", status: installed },
    { name: "a", version: "1-r0" },
  ];
  for (const order of [entries, entries.toReversed()]) {
    const item = packages(order, []).get("a");
    assert.equal(item.version, "2-r0");
    assert.equal(item.installed, "2-r0");
    assert.equal(item.update, false);
  }
});

test("messages and progress separate, wherever the stream splits", () => {
  const output =
    "(1/2) Installing ca (3-r0)\n10/100 install\n(2/2) Installing git (2-r0)\n100/100 install\nOK: 1 B in 2 packages\n\nexit 0\n";
  for (let at = 0; at <= output.length; at++) {
    const seen = [];
    const read = reader((done, total) => seen.push([done, total]));
    read.push(output.slice(0, at));
    read.push(output.slice(at));
    const { text, ok } = read.end();
    assert.equal(ok, true);
    assert.deepEqual(seen, [
      [10, 100],
      [100, 100],
    ]);
    assert.deepEqual(steps(text), [
      { verb: "Installing", name: "ca" },
      { verb: "Installing", name: "git" },
    ]);
  }
  const cut = reader(() => {});
  cut.push("(1/2) Installing ca (3-r0)\n");
  assert.equal(cut.end().ok, false);
});

test("errors lose their prefix and keep their cause", () => {
  assert.equal(reason("ERROR: Unable to lock database: Busy\n"), "Unable to lock database: Busy");
  assert.equal(
    reason("ERROR: unable to select packages:\n  nosuch (no such package):\n    required by: x\n"),
    "unable to select packages: nosuch (no such package):",
  );
  assert.equal(reason("OK\n"), "");
});

test("sizes read back in the order they were shown", () => {
  assert.deepEqual([1, 28915, 999999, 4706009, 83688253].map(size), [
    "1 kB",
    "29 kB",
    "1000 kB",
    "4.7 MB",
    "84 MB",
  ]);
  assert.ok(bytes("905 kB") < bytes("1.3 MB"));
  assert.deepEqual(names(["busybox", "so:libz>=1", "!old", "busybox=1.2"]), ["busybox", "so:libz"]);
});
