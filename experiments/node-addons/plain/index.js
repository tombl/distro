// Lightning CSS requires this package for its native half. Both halves have to be
// of the same version, so this loads the build for the package that asks.
const { existsSync, readdirSync } = require("node:fs");
const { findPackageJSON } = require("node:module");

const FOR = "lightningcss";

// Another version may ask next, in the same process.
delete require.cache[__filename];

const asker = module.parent?.filename;
const manifest = asker && findPackageJSON("..", asker);
const { name, version } = manifest ? require(manifest) : {};
const addon = `${__dirname}/${version}/${FOR}.node`;

if (name !== FOR || !existsSync(addon)) {
  const builds = readdirSync(__dirname, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  const problem =
    name === FOR
      ? `${FOR} ${version} has no build for ${process.platform}/${process.arch}`
      : `can't tell which version of ${FOR} is bundled in ${asker}`;
  const error = new Error(`${problem}. There are builds of ${builds.join(", ")}.`);
  error.code = "ERR_NO_NATIVE_BUILD";
  // Some packages catch this and report only that a file is missing. This is
  // printed even if the program ends right after.
  console.error(`${FOR}: ${error.message}`);
  throw error;
}

module.exports = require(addon);
