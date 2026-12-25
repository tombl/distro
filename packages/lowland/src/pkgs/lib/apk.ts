// SPDX-License-Identifier: MIT

import { type Artifact, exec, merge, select, tree } from "../../build/index.ts";
import { apkTools } from "../apk-tools/recipe.ts";
import { closure, type Package, type Recipe } from "./package.ts";
import { BUILD_ENV, busybox_files } from "./seed.ts";

const ARCH = "wasm32";
/** The date of the files in published packages: 1 January 1980. */
const SOURCE_DATE_EPOCH = "315532800";

// Only apk itself: the packages are local, so it needs no certificates.
const tools = () => merge(busybox_files, apkTools().files);

const version_of = ({ version }: Package) => `${version}-r0`;

/**
 * An unsigned APK of one package. apk installs its dependencies from theirs.
 * `scripts` are for apk to run, by when: `post-install`, for example.
 */
export function apk(
  made: Package,
  { scripts = {} }: { readonly scripts?: Readonly<Record<string, Artifact>> } = {},
): Artifact {
  const { name, description, license, dependencies, replaces, provides } = made;
  const info = {
    arch: ARCH,
    depends: dependencies.map((recipe) => recipe().name).join(" "),
    description,
    license,
    name,
    origin: name,
    provides: provides.join(" "),
    replaces: replaces.join(" "),
    version: version_of(made),
  };
  const args = Object.entries(info).flatMap(([key, value]) =>
    value ? ["--info", `${key}:${value}`] : [],
  );
  const script_files: Record<string, Artifact> = {};
  for (const [when, script] of Object.entries(scripts)) {
    script_files[`/scripts/${when}`] = script;
    args.push("--script", `${when}:/scripts/${when}`);
  }
  return exec({
    label: `apk ${name}`,
    root: merge(tools(), tree({ "/package": made.files, ...script_files })),
    env: { ...BUILD_ENV, SOURCE_DATE_EPOCH },
    argv: ["apk", "mkpkg", "--compression", "deflate:9", "--files", "/package", ...args].concat(
      "--output",
      "/out",
    ),
  });
}

// Published packages never change, so each file's name includes a digest of its
// contents. Only the index, Packages.adb, changes between releases. It records
// how the names are made, so that apk can work out each package's URL.
//
// Index the packages under plain names, then ask apk for the URLs. mkndx warns
// that the plain names aren't what the index says.
const INDEX = `
mkdir -p "/out/$ARCH" /out/staging
cd /out
cp /packages/* staging/
apk --allow-untrusted mkndx --compression deflate:9 --description "Lowland packages" \\
  --pkgname-spec "$PKGNAME_SPEC" --output "$ARCH/Packages.adb" staging/*.apk
apk --allow-untrusted --no-network --arch "$ARCH" --repository "/out/$ARCH/Packages.adb" \\
  fetch --from none --simulate --url --all-matches '*' > /tmp/urls
while IFS= read -r url; do
  name=\${url##*/}
  mv "staging/\${name%.*.apk}.apk" "$ARCH/$name"
done < /tmp/urls
# A missing entry would leave a package behind.
rmdir staging
`;

/** An unsigned repository of exactly these packages, and APKs made with {@link apk} by file name. */
export function repository(
  packages: readonly Package[],
  others: Readonly<Record<string, Artifact>> = {},
): Artifact {
  const files = [
    ...packages.map((made) => [`${made.name}-${version_of(made)}.apk`, apk(made)] as const),
    ...Object.entries(others),
  ].map(([name, contents]) => [`/packages/${name}`, contents] as const);
  return exec({
    label: "repository",
    root: merge(tools(), tree(Object.fromEntries(files))),
    env: {
      ...BUILD_ENV,
      ARCH,
      PKGNAME_SPEC: "${name}-${version}.${hash:16}.apk",
    },
    argv: ["sh", "-euc", INDEX],
  });
}

// apk records what it was asked for in /etc/apk/world, so a version there would
// stop upgrades. Its log has the time and this step's paths.
const INSTALL = `
mkdir -p /out/system
apk --root /out/system --arch "$ARCH" --allow-untrusted --no-network \\
  --repository "/repository/$ARCH/Packages.adb" add --initdb "$@"
rm /out/system/var/log/apk.log
cd /out/system
mkdir -p dev mnt proc root run sys tmp
chmod 1777 tmp
`;

/**
 * The root filesystem of a system with these packages and everything they need,
 * installed by apk. Its users can upgrade the packages and remove them, and a
 * dependency goes once nothing needs it.
 */
export function system(recipes: readonly Recipe[]): Artifact {
  const names = recipes.map((recipe) => recipe().name);
  const made = exec({
    label: `apk add ${names.join(" ")}`,
    root: merge(tools(), tree({ "/repository": repository(closure(recipes)) })),
    env: { ...BUILD_ENV, ARCH },
    argv: ["sh", "-euc", INSTALL, "sh", ...names],
  });
  return select(made, "/system");
}
