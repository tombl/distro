// SPDX-License-Identifier: MIT
// In the Lowland SDK run
// $CC -O2 -nostdlib -Wl,--no-entry,--import-memory,--shared-memory,--initial-memory=100663296,--max-memory=268435456 scripts/bench-pagewalk.c -o /tmp/rings
// node scripts/bench-pagewalk.js /path/to/kernel/dist/index.js /tmp/rings
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [host, guest] = process.argv.slice(2);
assert(guest, "expected HOST/index.js GUEST");
const { bootMachine, bootConsole, consoleDevice, entropyDevice } = await import(
  pathToFileURL(host)
);
const cwd = mkdtempSync(join(tmpdir(), "lowland-rings-"));
let initcpio;
try {
  writeFileSync(join(cwd, "init"), readFileSync(guest), { mode: 0o755 });
  initcpio = execFileSync("cpio", ["--quiet", "--owner=0:0", "-oH", "newc"], {
    cwd,
    input: "init\n",
  });
} finally {
  rmSync(cwd, { recursive: true });
}

let text = "",
  machine;
const sink = () =>
  new WritableStream({
    write(chunk) {
      text += new TextDecoder().decode(chunk);
      if (text.includes("RESULT=0")) machine.close();
    },
  });
machine = await bootMachine({
  cpus: 1,
  initcpio,
  args: ["quiet"],
  plugins: [bootConsole(sink()), consoleDevice(null, sink()), entropyDevice()],
});
const timeout = setTimeout(() => machine.close(), 60000);
try {
  await machine.closed;
} finally {
  clearTimeout(timeout);
}
assert.match(text, /RESULT=0/, text);
const groups = new Map();
for (const [, stride, pages, ns] of text
  .split("RINGS")
  .at(-1)
  .matchAll(/^(\d+) (\d+) (\d+)\r?$/gm)) {
  const key = `${pages} pages, stride ${stride}`;
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(+ns / (1 << 20));
}
assert.equal(groups.size, 7);
const summary = {};
for (const [key, ns] of groups) {
  assert.equal(ns.length, 30);
  const sorted = ns.toSorted((a, b) => a - b);
  summary[key] = { p50: sorted[14], p90: sorted[26], max: sorted[29], ns };
}
console.log(JSON.stringify({ host, guest, summary }, null, 2));
