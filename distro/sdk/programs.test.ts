// Programs built with the SDK on the build machine (the build, cargo-ports
// and zig-build checks), run in one shared guest. The image
// (sdk-programs.erofs) installs them with BusyBox and nothing else.

import assert from "node:assert/strict";
import { test } from "node:test";
import { bootLinux, check, suiteAsset } from "../vm-test/driver.ts";

const image = await suiteAsset("sdk", "sdk-programs.erofs");

interface Case {
  argv: string[];
  /** The whole standard output, less its trailing newlines. */
  stdout: string | RegExp;
  env?: Record<string, string>;
}

const cases: Record<string, Case> = {};
for (const program of [
  "hello-c",
  "hello-c-rust-target",
  "hello-c-thinlto",
  "hello-cmake",
  "hello-meson",
]) {
  cases[program] = { argv: [program], stdout: "hello from C" };
}
for (const program of ["hello-cxx", "hello-cxx-lto", "hello-cmake-cxx", "hello-meson-cxx"]) {
  cases[program] = { argv: [program], stdout: "hello from C++" };
}
Object.assign(cases, {
  "hello-args": {
    argv: ["hello-args", "Linux"],
    env: { SDK_GREETING: "hello" },
    stdout: "hello Linux",
  },
  hello: { argv: ["hello"], stdout: "Hello, world!" },
  "hello --greeting": { argv: ["hello", "--greeting=hi"], stdout: "hi" },
  "hello-rust": { argv: ["hello-rust"], stdout: "hello from Rust" },
  "rust-cc": { argv: ["rust-cc"], stdout: "C and Rust agree on stat" },
  "check-ports": { argv: ["check-ports"], stdout: "ABI checked" },
  "installed-ports": { argv: ["installed-ports"], stdout: "ABI checked" },
  "install-test": { argv: ["install-test"], stdout: "" },
  "hello-go": { argv: ["hello-go"], stdout: "hello from Go" },
  "hello-cgo": { argv: ["hello-cgo"], stdout: "hello from C via Go" },
  "check-modules": { argv: ["check-modules"], stdout: "Go module ports checked" },
  // The unmodified `zig init` project prints its own advice.
  greeter: { argv: ["greeter"], stdout: /zig build test/ },
  "zig-smoke-Debug": {
    argv: ["zig-smoke-Debug", "alpha", "beta"],
    env: { ZIG_SMOKE: "works" },
    stdout: "",
  },
  "zig-smoke-ReleaseSafe": {
    argv: ["zig-smoke-ReleaseSafe", "alpha", "beta"],
    env: { ZIG_SMOKE: "works" },
    stdout: "",
  },
} satisfies Record<string, Case>);

test("SDK programs", { timeout: 600_000 }, async (t) => {
  await using linux = await bootLinux({ image });

  for (const [name, { argv, env, stdout }] of Object.entries(cases)) {
    await t.test(name, async () => {
      const output = (await check(linux, argv, { env, cwd: "/tmp" })).replace(/\n+$/, "");
      if (typeof stdout === "string") assert.equal(output, stdout);
      else assert.match(output, stdout);
    });
  }
});
