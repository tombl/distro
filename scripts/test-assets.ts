// How the site's browser tests find what Nix builds for them: the site, its
// APK repository and that repository's key. They are in the directory
// $LOWLAND_TEST_ASSETS names, or the first use builds `.#test-assets`. The
// other tests build what they boot, with packages/lowland/test/build.ts.
import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const repository = dirname(dirname(fileURLToPath(import.meta.url)));
let directory: Promise<string> | undefined;

export function testAssets(): Promise<string> {
  const configured = process.env.LOWLAND_TEST_ASSETS;
  if (configured) return Promise.resolve(configured);
  directory ??= promisify(execFile)(
    "nix",
    ["build", `${repository}#test-assets`, "--no-link", "--print-out-paths"],
    { encoding: "utf8" },
  ).then(
    ({ stdout }) => stdout.trim(),
    (error) => {
      directory = undefined;
      throw error;
    },
  );
  return directory;
}

export async function testAsset(name: string): Promise<string> {
  return join(await testAssets(), name);
}
