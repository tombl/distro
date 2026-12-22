// SPDX-License-Identifier: MIT

import { type Artifact, exec, tree, union } from "../../build/value.ts";
import apk_tools from "../apk-tools/recipe.ts";
import type { Package } from "./pkg.ts";
import { BUILD_ENV, shell } from "./seed.ts";

const arch = "wasm32";

export interface ApkBuildOptions {
  /** Tools for packaging. Defaults to the seed's BusyBox and apk-tools. */
  readonly root?: Artifact;
}

function version(pkg: Package) {
  const revision = pkg.apk?.revision ?? 0;
  if (!Number.isSafeInteger(revision) || revision < 0) throw new TypeError("invalid APK revision");
  return `${pkg.version}-r${revision}`;
}

// Only the program: the APKs are local, so the CA certificates aren't needed.
const tools = () => union(shell, apk_tools().output);

/** Pack only this output. apk installs its dependencies separately. */
function pack(pkg: Package, { root = tools() }: ApkBuildOptions = {}): Artifact {
  for (const key of ["description", "license"] as const)
    if (!pkg[key]) throw new TypeError(`${pkg.name} needs a ${key} to be packed as an APK`);
  const depends = [...new Set(pkg.runtimeDeps.map((dep) => dep.name))];
  const info = {
    arch,
    depends: depends.join(" "),
    description: pkg.description,
    license: pkg.license,
    name: pkg.name,
    origin: pkg.name,
    provides: pkg.apk?.provides?.join(" "),
    replaces: pkg.apk?.replaces?.join(" "),
    version: version(pkg),
  };
  const args = Object.entries(info).flatMap(([key, value]) =>
    value ? ["--info", `${key}:${value}`] : [],
  );
  return exec({
    label: `apk ${pkg.name}`,
    root: tree({ "/": root, "/package": pkg.output }),
    // Match the timestamp used by the existing repository.
    env: { ...BUILD_ENV, SOURCE_DATE_EPOCH: "315532800" },
    argv: [
      "apk",
      "mkpkg",
      "--compression",
      "deflate:9",
      "--files",
      "/package",
      ...args,
      "--output",
      "/out",
    ],
  });
}

// Published APKs are written once and served as immutable, so each file name
// includes a digest of its contents. Only Packages.adb changes between
// releases. It records the name format so apk can derive each package's URL.
//
// Index the packages under their original names, then ask apk for the URLs it
// derives. mkndx warns that the original names differ from the format.
const script = `
mkdir -p "/out/$ARCH" /out/staging
cd /out
# Copy the packages for a current modification time. Build inputs are dated
# 1970, and mkndx crashes on those, taking them to be indexed already.
cp /packages/* staging/
apk --allow-untrusted mkndx \
  --compression deflate:9 \
  --description "$DESCRIPTION" \
  --pkgname-spec "$PKGNAME_SPEC" \
  --output "$ARCH/Packages.adb" staging/*.apk
apk --allow-untrusted --no-network --arch "$ARCH" \
  --repository "/out/$ARCH/Packages.adb" \
  fetch --from none --simulate --url --all-matches '*' > /tmp/urls
while IFS= read -r url; do
  name=\${url##*/}
  mv "staging/\${name%.*.apk}.apk" "$ARCH/$name"
done < /tmp/urls
# A missing entry would leave an APK behind.
rmdir staging
`;

export interface RepositoryOptions extends ApkBuildOptions {
  readonly description?: string;
  /** Other unsigned APKs indexed by their original, unhashed filenames. */
  readonly files?: Readonly<Record<string, Artifact>>;
}

/** Build an unsigned repository of exactly the listed packages. */
function repository(packages: readonly Package[], options: RepositoryOptions = {}): Artifact {
  const { root = tools(), description = "Lowland" } = options;
  const files: Record<string, Artifact> = {};
  function add(name: string, file: Artifact) {
    if (!/^[A-Za-z0-9_+][A-Za-z0-9_.+~-]*\.apk$/.test(name))
      throw new TypeError(`invalid APK filename: ${name}`);
    const path = `/packages/${name}`;
    if (Object.hasOwn(files, path)) throw new Error(`duplicate APK: ${name}`);
    files[path] = file;
  }
  for (const [name, file] of Object.entries(options.files ?? {})) add(name, file);
  for (const pkg of packages) add(`${pkg.name}-${version(pkg)}.apk`, pack(pkg, { root }));
  if (!Object.keys(files).length) throw new Error("empty APK repository");
  return exec({
    label: "repository",
    root: tree({ "/": root, ...files }),
    env: {
      ...BUILD_ENV,
      ARCH: arch,
      DESCRIPTION: description,
      PKGNAME_SPEC: "${name}-${version}.${hash:16}.apk",
    },
    argv: ["/bin/sh", "-euc", script],
  });
}

/** Create an unsigned package with apk(pkg), or an index with apk.repository(packages). */
export const apk = Object.assign(pack, { repository });
