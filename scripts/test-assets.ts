// The one way tests find Nix-built assets: a directory with a fixed layout,
// named by $LOWLAND_TEST_ASSETS. Nix checks set it to a link farm holding only
// what the check needs; outside Nix, the first use builds `.#test-assets`,
// which holds everything. distro/npm/test-assets.nix lists the layout.
//
// The VM test suites in test-suites.json read the same layout through
// suiteAsset(). Each suite names its assets there, so its prebuilt images can
// be built alone (`.#test-assets.suites.<suite>`), or copied out of Nix once
// by `node scripts/test-vm.ts export` and used later without Nix at all.
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const repository = dirname(dirname(fileURLToPath(import.meta.url)));
let directory: Promise<string> | undefined;

function nixBuild(attribute: string): Promise<string> {
  return promisify(execFile)(
    "nix",
    ["build", `${repository}#${attribute}`, "--no-link", "--print-out-paths"],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  ).then(({ stdout }) => stdout.trim());
}

export function testAssets(): Promise<string> {
  const configured = process.env.LOWLAND_TEST_ASSETS;
  if (configured) return Promise.resolve(configured);
  directory ??= nixBuild("test-assets").catch((error) => {
    directory = undefined;
    throw error;
  });
  return directory;
}

export async function testAsset(name: string): Promise<string> {
  return join(await testAssets(), name);
}

/** One entry of test-suites.json. */
export interface TestSuite {
  description: string;
  /** Test files, relative to the repository root. */
  tests: string[];
  /** The assets the tests read, by their name in the layout. */
  assets: string[];
}

export const suitesPath = join(repository, "scripts/test-suites.json");

export function testSuites(): Record<string, TestSuite> {
  return JSON.parse(readFileSync(suitesPath, "utf8"));
}

export function testSuite(name: string): TestSuite {
  const suite = testSuites()[name];
  if (!suite) throw new Error(`${suitesPath} has no suite named ${name}`);
  return suite;
}

const suiteDirectories = new Map<string, Promise<string>>();

/**
 * The directory holding a suite's assets: $LOWLAND_TEST_ASSETS when set,
 * which may be a copy downloaded with no Nix around, or else a build of just
 * this suite's assets.
 */
export function suiteAssets(suite: string): Promise<string> {
  testSuite(suite);
  const configured = process.env.LOWLAND_TEST_ASSETS;
  if (configured) return Promise.resolve(configured);
  let pending = suiteDirectories.get(suite);
  if (!pending) {
    pending = nixBuild(`test-assets.suites.${suite}`).catch((error) => {
      suiteDirectories.delete(suite);
      throw error;
    });
    suiteDirectories.set(suite, pending);
  }
  return pending;
}

/** The path of one asset the suite declares in test-suites.json. */
export async function suiteAsset(suite: string, name: string): Promise<string> {
  if (!testSuite(suite).assets.includes(name)) {
    throw new Error(`suite ${suite} reads ${name} without listing it in ${suitesPath}`);
  }
  const path = join(await suiteAssets(suite), name);
  if (!existsSync(path)) {
    throw new Error(
      `${path} is missing: point LOWLAND_TEST_ASSETS at a directory from ` +
        `\`node scripts/test-vm.ts export <directory> ${suite}\`, or unset it to build with Nix`,
    );
  }
  return path;
}
