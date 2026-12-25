// SPDX-License-Identifier: MIT

import { type Artifact, exec, tree, union } from "../../build/value.ts";
import apk_tools from "../apk-tools/recipe.ts";
import type { Package } from "./pkg.ts";
import { BUILD_ENV, shell } from "./seed.ts";

const arch = "wasm32";

/**
 * The revision of a package that sets none. It goes up when every package has
 * to be installed again though its own version stays the same, as after a change
 * to the format of programs. A revision that a package sets must be higher.
 */
const REVISION = 1;

export interface ApkBuildOptions {
  /** Tools for packaging. Defaults to the seed's BusyBox and apk-tools. */
  readonly root?: Artifact;
}

function version(pkg: Package) {
  const revision = pkg.apk?.revision ?? REVISION;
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
    env: BUILD_ENV,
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
# Copy the packages for a current modification time. mkndx takes files that are
# older than its index to be in it already.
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
    argv: ["sh", "-euc", script],
  });
}

/** The packages and everything they need at run time. */
function closure(packages: readonly Package[]): Package[] {
  const found = new Set<Package>();
  const visit = (pkg: Package) => {
    if (found.has(pkg)) return;
    found.add(pkg);
    for (const dep of pkg.runtimeDeps) visit(dep);
  };
  for (const pkg of packages) visit(pkg);
  return [...found];
}

/**
 * A system tree with apk's database: what `apk add` installs for these
 * packages, plus the directories a system mounts on. Its users can upgrade the
 * packages and remove them, and dependencies go once nothing needs them.
 */
function install_system(packages: readonly Package[], { root = tools() }: ApkBuildOptions = {}) {
  return exec({
    label: "apk add",
    root: tree({ "/": root, "/repository": repository(closure(packages), { root }) }),
    env: BUILD_ENV,
    argv: [
      "sh",
      "-euc",
      // apk records these arguments in /etc/apk/world, so a version there would
      // stop upgrades. Its log has the time and this build's paths.
      `apk --root /out --arch ${arch} --allow-untrusted --no-network \
  --repository /repository/${arch}/Packages.adb add --initdb "$@"
mv /out/var/log/apk.log /tmp
cd /out
mkdir -p dev mnt proc root run sys
mkdir -m 1777 tmp`,
      "apk",
      ...packages.map(({ name }) => name),
    ],
  });
}

/**
 * Create an unsigned package with apk(pkg), an index with
 * apk.repository(packages), or a system with apk.install(packages).
 */
export const apk = Object.assign(pack, { repository, install: install_system });
