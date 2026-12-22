import { execFileSync } from "node:child_process";
import { test } from "@playwright/test";

// The first run may have to build every package.
test.setTimeout(0);

test("build the site and a signed repository of its packages", () => {
  const cwd = new URL("../../..", import.meta.url);
  const run = (command: string, ...args: string[]) =>
    execFileSync(command, args, { cwd, stdio: "inherit" });
  run("pnpm", "--filter=@lowland/site", "build");
  run("node", "scripts/apk-repository.ts", "--test", "packages/browser-tests/build");
});
