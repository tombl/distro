#!/usr/bin/env node

// Puts what the packages need but don't build themselves where they look for
// it: the kernel and the guest agent, built by Nix from bootstrap/, and the
// images that recipes make. The seeds go to the default store, so
// recipes build before a release has published it.

import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { workspaceRoot } from "./packages.ts";

const root = workspaceRoot();
const assets = join(root, "packages/lowland/assets");
const run = (command: string, args: string[]) =>
  execFileSync(command, args, { cwd: root, stdio: "inherit" });

// One command builds them side by side, and prints their paths in this order.
const names = ["linux", "guest-agent.initramfs", "build-seed", "rust-seed"];
const [linux, agent, seed, rustSeed] = execFileSync(
  "nix",
  ["build", "--no-link", "--print-out-paths", ...names.map((name) => `.#${name}`)],
  { cwd: root, encoding: "utf8", stdio: ["inherit", "pipe", "inherit"] },
)
  .trim()
  .split("\n");
if (!linux || !agent || !seed || !rustSeed) throw new Error("nix build printed too few paths");

mkdirSync(assets, { recursive: true });
for (const [from, name] of [
  [join(linux, "vmlinux.wasm"), "vmlinux.wasm"],
  [agent, "agent.cpio"],
] as const) {
  copyFileSync(from, join(assets, name));
  // Files in the Nix store are read-only, which would stop the next copy.
  chmodSync(join(assets, name), 0o644);
}
// Where recipes look unless told otherwise.
process.env.LOWLAND_FETCHED ??= join(
  process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
  "lowland/build",
);
run(process.execPath, ["packages/lowland/ci/packages.ts", "seed", seed]);
run(process.execPath, ["packages/lowland/ci/packages.ts", "seed", rustSeed, "rust"]);
run("pnpm", ["--filter=lowland", "build:images"]);
