// SPDX-License-Identifier: MIT

import { Artifact, exec, merge, select, tree, union } from "../../build/value.ts";
import { BUILD_ENV } from "./seed.ts";
import { CONFIG_SITE, config_site, stdenv, with_max_memory } from "./stdenv.ts";

/** Packaging metadata. Build commands never see these fields. */
export interface ApkOptions {
  readonly revision?: number;
  readonly provides?: readonly string[];
  /**
   * Packages whose files this one's replace, such as BusyBox's for GNU sed.
   * It applies to trees too: see {@link install}.
   */
  readonly replaces?: readonly string[];
}

interface Metadata {
  readonly name: string;
  readonly version: string;
  /**
   * What it is for: a short phrase, without its name or a full stop. An APK
   * needs one.
   */
  readonly description?: string;
  /** SPDX license identifier or expression. An APK needs one. */
  readonly license?: string;
  readonly apk?: ApkOptions;
  readonly runtimeDeps?: readonly Package[];
}

/**
 * A package: the tree its own build installed ({@link Package.output}) with
 * those of its {@link Package.runtimeDeps} and theirs, combined as
 * {@link install} does. Use it wherever an artifact goes, such as a machine's
 * root or another package's `buildDeps`.
 */
export class Package extends Artifact {
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  readonly license?: string;
  readonly apk?: ApkOptions;
  /** What this package's build installed, without its dependencies. */
  readonly output: Artifact;
  /** The packages anything using this one also needs, at run time or to link against it. */
  readonly runtimeDeps: readonly Package[];

  /** Use {@link pkg}. */
  constructor(
    metadata: Metadata,
    output: Artifact,
    runtime_deps: readonly Package[],
    outputs: readonly (readonly [name: string, output: Package])[] = [],
  ) {
    const deps = Object.freeze([...runtime_deps]);
    const { name, version, apk } = metadata;
    super(combine([{ name, version, apk, output, runtimeDeps: deps }]).source);
    this.name = name;
    this.version = version;
    this.description = metadata.description;
    this.license = metadata.license;
    if (apk)
      this.apk = Object.freeze({
        ...apk,
        provides: apk.provides && Object.freeze([...apk.provides]),
        replaces: apk.replaces && Object.freeze([...apk.replaces]),
      });
    this.output = output;
    this.runtimeDeps = deps;
    for (const [key, value] of outputs) {
      if (key in this)
        throw new TypeError(`${this.name}: an output cannot be named ${key}, a Package property`);
      Object.defineProperty(this, key, { value, enumerable: true });
    }
    Object.freeze(this);
  }
}

type Installable = Pick<Package, "name" | "version" | "apk" | "output" | "runtimeDeps">;

/** The outputs of packages and their runtime closure, replaced files first. */
function combine(packages: readonly Installable[]): Artifact {
  const closure = new Set<Installable>();
  const visit = (pkg: Installable) => {
    if (closure.has(pkg)) return;
    closure.add(pkg);
    for (const dep of pkg.runtimeDeps) visit(dep);
  };
  for (const pkg of packages) visit(pkg);

  const replaced = new Map<Installable, Installable[]>();
  for (const pkg of closure)
    replaced.set(
      pkg,
      [...closure].filter((other) => replaces(pkg, other)),
    );

  // A package goes in the layer above every package it replaces.
  const depths = new Map<Installable, number>();
  const depth = (pkg: Installable, above: readonly Installable[] = []): number => {
    if (above.includes(pkg))
      throw new Error(`packages replace each other: ${above.map(({ name }) => name).join(", ")}`);
    let result = depths.get(pkg);
    if (result === undefined) {
      const below = replaced.get(pkg)!.map((other) => depth(other, [...above, pkg]) + 1);
      result = Math.max(0, ...below);
      depths.set(pkg, result);
    }
    return result;
  };
  const layered = (members: Iterable<Installable>): Artifact[] => {
    // Packages can share an output, such as an empty one.
    const layers: Set<Artifact>[] = [];
    for (const pkg of members) (layers[depth(pkg)] ??= new Set()).add(pkg.output);
    return layers.filter(Boolean).map((outputs) => union(...outputs));
  };

  // A layer would also hide the files of packages this one doesn't replace.
  // Combining it strictly with those makes a conflict an error. The layers
  // come after and hold all the same files, so the result is theirs alone.
  const checks: Artifact[] = [];
  for (const pkg of closure) {
    if (depth(pkg) === 0) continue;
    const others = [...closure].filter(
      (other) =>
        other !== pkg && !replaced.get(pkg)!.includes(other) && !replaced.get(other)!.includes(pkg),
    );
    if (others.length) checks.push(union(pkg.output, merge(...layered(others))));
  }
  const layers = layered(closure);
  return layers.length > 1 ? merge(...checks, ...layers) : (layers[0] ?? union());
}

/** Whether a package's `replaces` names another, at a version it has. */
function replaces(pkg: Installable, other: Installable): boolean {
  if (pkg.name === other.name) return false;
  return (pkg.apk?.replaces ?? []).some((entry) => {
    const [, name, operator, wanted] = /^([^<>=~]*)([<>=~]*)(.*)$/s.exec(entry)!;
    if (name !== other.name) return false;
    if (!operator) return true;
    const order = compare_versions(`${other.version}-r${other.apk?.revision ?? 0}`, wanted!);
    if (operator === "<") return order < 0;
    if (operator === "<=") return order <= 0;
    if (operator === "=") return order === 0;
    if (operator === ">=") return order >= 0;
    if (operator === ">") return order > 0;
    throw new TypeError(`${pkg.name}: cannot check ${entry} when combining trees`);
  });
}

/** Orders versions as apk does, if they are only numbers. */
function compare_versions(a: string, b: string): number {
  const [x, y] = [a, b].map((version) => {
    const match = /^((?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*))*)(?:-r(\d+))?$/.exec(version);
    if (!match) throw new TypeError(`cannot compare the version ${version}`);
    // After the numbers, more numbers beat a revision, which beats nothing.
    return [...match[1]!.split(".").map(Number), Number(match[2] ?? -1) - 2 ** 32];
  }) as [number[], number[]];
  const i = x.findIndex((part, i) => part !== y[i]);
  return i < 0 ? 0 : x[i]! - y[i]!;
}

/**
 * The files of these packages and everything they need at run time, as apk
 * would install them. A package's files win over those of the packages it
 * `replaces`. Any other file that two packages disagree on is a build error,
 * as in {@link union}.
 */
export function install(...packages: Package[]): Artifact {
  return combine(check_packages(packages, "install()'s arguments"));
}

/** What an extra output needs, beyond its own files. */
export interface OutputOptions {
  /** Packages anything using this output also needs. The main output is not implied. */
  readonly runtimeDeps?: readonly Package[];
}

/**
 * Extra outputs by name, each `true` or its {@link OutputOptions}. (`& object`
 * keeps `false` out: TypeScript skips the weak-type check inside the
 * intersection {@link PackageOptions.outputs} is checked against.)
 */
export type Outputs = { readonly [name: string]: true | (OutputOptions & object) };

/**
 * Names an output cannot have: `out`, and a Package's properties. Names a
 * Package inherits, such as `constructor`, are rejected when the recipe runs.
 */
export type ReservedOutputName = "out" | keyof Package;

/** A recipe can install files, supply an existing tree, or just group dependencies. */
export type PackageOptions = BuildRecipe | TreeRecipe;

interface TreeRecipe extends Metadata {
  readonly output?: Artifact;
  readonly build?: never;
  readonly src?: never;
  readonly outputs?: never;
  readonly env?: never;
  readonly cache?: never;
  readonly maxMemory?: never;
  readonly root?: never;
  readonly buildDeps?: never;
}

/** A tool can contribute its binaries, configuration and writable directories together. */
export type Cache = (name: string) => {
  readonly buildDeps?: readonly Package[];
  readonly env?: Readonly<Record<string, string>>;
  readonly caches: Readonly<Record<string, string>>;
};

interface BuildRecipe extends Metadata {
  readonly output?: never;
  /** The source tree the build runs in, at /build, such as `source(pin)`. */
  readonly src: Artifact;
  /**
   * Packages in the build's root, with their runtime dependencies, and nowhere
   * else. Their files replace those of {@link BuildRecipe.root}.
   */
  readonly buildDeps?: readonly Package[];
  /**
   * Extra outputs, each a package named after this one and the output that
   * gets the files the build installs into `$name`, such as
   * `outputs: { dev: true }` for headers and static libraries in `$dev`. An
   * output has only the runtime dependencies it lists:
   * `{ dev: { runtimeDeps: [zlib()] } }`.
   */
  readonly outputs?: Outputs & { readonly [K in ReservedOutputName]?: never };
  /** Overrides for {@link BUILD_ENV}. Output paths and enabled cache paths are reserved. */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * A shell script run with `sh -e` in the source, at /build. It installs
   * into `$out`, and each extra output's variable, with an FHS layout:
   * usually `--prefix=/usr` and `make DESTDIR="$out" install`. The
   * directories exist already. /bin, /sbin, /lib and /usr/sbin are links into
   * /usr, so installing a file there is an error. `$CORES` is the machine's CPU count.
   */
  readonly build: string;
  /** Configure an incremental build tool, such as `cache: lib.ccache()`. */
  readonly cache?: Cache;
  /**
   * The most memory each program this links can use, in bytes and a multiple
   * of 64 KiB. Defaults to the platform's 256 MiB.
   */
  readonly maxMemory?: number;
  /**
   * What everything builds on. Defaults to {@link stdenv}: a compiler, a shell
   * and make.
   */
  readonly root?: Artifact;
}

const METADATA = ["name", "version", "description", "license", "apk", "runtimeDeps"];
const OPTIONS = new Set([
  ...METADATA,
  "src",
  "buildDeps",
  "outputs",
  "env",
  "build",
  "cache",
  "maxMemory",
  "root",
]);
const TREE_OPTIONS = new Set([...METADATA, "output"]);
const APK_OPTIONS = new Set(["revision", "provides", "replaces"]);
const OUTPUT_OPTIONS = new Set(["runtimeDeps"]);
/** What the usual outputs hold, for their descriptions. */
const OUTPUT_CONTENTS: Record<string, string> = {
  dev: "development files",
  doc: "documentation",
};
const OUTPUT_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function check_keys(value: object, allowed: Set<string>, what: string) {
  for (const key of Object.keys(value))
    if (!allowed.has(key)) throw new TypeError(`${what} has no option ${key}`);
}

function check_packages(value: unknown, what: string): readonly Package[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((dep) => !(dep instanceof Package))) {
    throw new TypeError(`${what} must be an array of packages`);
  }
  return value;
}

// Directories that are links into /usr: see filesystem/links.ts. A package's
// own files there would replace the link, or be hidden by it.
const LINKED = ["/bin", "/lib", "/sbin", "/usr/sbin"];
const CHECK_LINKED = `
for path in ${LINKED.map((path) => `/out/*${path}`).join(" ")}; do
  if [ -e "$path" ] || [ -L "$path" ]; then
    echo "$path should be in /usr/bin or /usr/lib" >&2
    exit 1
  fi
done`;

function check_linked(name: string, output: Artifact) {
  if (output.source.kind !== "tree") return;
  for (const [path] of output.source.entries)
    if (LINKED.some((linked) => path.startsWith(`${linked}/`)))
      throw new TypeError(`${name}: ${path} should be in /usr/bin or /usr/lib`);
}

// The build's root is the standard environment, overlaid with its build
// dependencies and the source at /build. It installs into /out/out and /out/<output>, which become the
// package and its extra outputs.
function make_package(options: PackageOptions): Package {
  if (typeof options !== "object" || options === null)
    throw new TypeError("a package recipe returns its options");
  const { name, version } = options;
  if (typeof name !== "string" || name === "") throw new TypeError("a package needs a name");
  if (typeof version !== "string") throw new TypeError(`${name} needs a version string`);
  if (options.apk !== undefined) check_keys(options.apk, APK_OPTIONS, name + ".apk");
  const runtime_deps = check_packages(options.runtimeDeps, `${name}'s runtimeDeps`);
  if (options.build === undefined) {
    check_keys(options, TREE_OPTIONS, name);
    const output = options.output === undefined ? tree({}) : options.output;
    if (!(output instanceof Artifact)) throw new TypeError(`${name}'s output must be an artifact`);
    check_linked(name, output);
    return new Package(options, output, runtime_deps);
  }
  check_keys(options, OPTIONS, name);
  if (!(options.src instanceof Artifact))
    throw new TypeError(`${name} needs a src: an artifact, such as lib.source(pin)`);
  if (typeof options.build !== "string")
    throw new TypeError(`${name}'s build must be a shell script`);

  const outputs = Object.entries(options.outputs ?? {}).map(([key, value]) => {
    if (!OUTPUT_NAME.test(key) || key === "out")
      throw new TypeError(`${name}: invalid output name ${JSON.stringify(key)}`);
    if (value === true) return [key, []] as const;
    if (typeof value !== "object" || value === null) {
      throw new TypeError(`${name}'s outputs.${key} must be true or an object of output options`);
    }
    check_keys(value, OUTPUT_OPTIONS, `${name}'s outputs.${key}`);
    return [
      key,
      check_packages(value.runtimeDeps, `${name}'s outputs.${key}.runtimeDeps`),
    ] as const;
  });

  if (options.cache !== undefined && typeof options.cache !== "function") {
    throw new TypeError(`${name}'s cache must be a cache helper`);
  }
  const cache = options.cache?.(name);
  const env: Record<string, string> = { ...BUILD_ENV, CONFIG_SITE, out: "/out/out" };
  for (const [key] of outputs) {
    if (Object.hasOwn(env, key) || Object.hasOwn(cache?.env ?? {}, key)) {
      throw new TypeError(`${name}: output ${key} conflicts with the build environment`);
    }
    env[key] = `/out/${key}`;
  }
  if (cache?.env && Object.hasOwn(cache.env, "out"))
    throw new TypeError(`${name}'s cache cannot set out`);
  Object.assign(env, cache?.env);
  for (const key of Object.keys(options.env ?? {})) {
    if (
      Object.hasOwn(cache?.env ?? {}, key) ||
      (Object.hasOwn(env, key) && !Object.hasOwn(BUILD_ENV, key) && key !== "CONFIG_SITE")
    ) {
      throw new TypeError(`${name}'s env cannot set ${key}: the package library sets it`);
    }
  }

  const { maxMemory } = options;
  if (
    maxMemory !== undefined &&
    !(Number.isInteger(maxMemory / 65536) && maxMemory > 0 && maxMemory <= 2 ** 32)
  ) {
    throw new TypeError(`${name}'s maxMemory must be a multiple of 64 KiB, up to 4 GiB`);
  }
  const root = options.root ?? stdenv();
  const build_deps = check_packages(options.buildDeps, `${name}'s buildDeps`);
  const built = exec({
    label: `${name}-${version}`,
    root: merge(
      maxMemory === undefined ? root : with_max_memory(root, maxMemory),
      union(
        install(...(cache?.buildDeps ?? []), ...build_deps),
        tree({ [CONFIG_SITE]: config_site, "/build": options.src }),
      ),
    ),
    cwd: "/build",
    env: { ...env, ...options.env },
    argv: [
      "sh",
      "-ec",
      `mkdir -p /out/out${outputs.map(([key]) => ` /out/${key}`).join("")}\n${options.build}${CHECK_LINKED}`,
    ],
    caches: cache?.caches,
  });
  const { description, license, apk } = options;
  const extra = outputs.map(
    ([key, deps]) =>
      [
        key,
        new Package(
          {
            name: `${name}-${key}`,
            version,
            description: description && `${description} (${OUTPUT_CONTENTS[key] ?? key})`,
            license,
            // They change together, so an upgrade needs a new one of each.
            apk: apk?.revision === undefined ? undefined : { revision: apk.revision },
          },
          select(built, `/${key}`),
          deps,
        ),
      ] as const,
  );
  return new Package(options, select(built, "/out"), runtime_deps, extra);
}

/**
 * A recipe: a function from overrides to package options. `pkg` infers its
 * whole type. Its parameter then gets the type of its destructured defaults,
 * and its result is still checked as {@link PackageOptions}, so an output
 * written `true` stays `true`.
 */
type Recipe<O = PackageOptions> = { recipe(overrides: unknown): O }["recipe"];

/** The overrides a recipe accepts, each optional. */
type OverridesOf<R extends Recipe> = R extends (overrides: infer O) => PackageOptions
  ? unknown extends O
    ? Record<string, never>
    : Partial<O>
  : never;

// Retain only the output names in inferred declarations. Retaining the recipe
// type here would inline the entire dependency graph in each consumer's .d.ts.
type WithOutputs<Names extends PropertyKey> = [Names] extends [never]
  ? Package
  : Package & { readonly [K in Names]: Package };

/**
 * Defines a lazy package recipe. Calling it without arguments shares one
 * package across the graph. Passing an override object evaluates the recipe
 * afresh, leaving the default package unchanged. Each declared extra output
 * is a property of the package it returns.
 *
 * ```ts
 * const sqlite3 = pkg(({ zlib = pkgs.zlib() }) => ({
 *   name: "sqlite3", version: "3.51.0", src: source(pin),
 *   buildDeps: [zlib], outputs: { dev: true }, build,
 * }));
 * sqlite3().dev;
 * sqlite3({ zlib: customZlib() });
 * ```
 */
export function pkg<R extends Recipe<BuildRecipe>>(
  define: R,
): (overrides?: OverridesOf<R>) => WithOutputs<keyof ReturnType<R>["outputs"]>;
export function pkg<R extends Recipe<TreeRecipe>>(
  define: R,
): (overrides?: OverridesOf<R>) => Package;
export function pkg(define: Recipe): () => Package {
  if (typeof define !== "function") throw new TypeError("pkg() takes a recipe function");
  let cached: Package | undefined;
  const make = (overrides: object) => make_package(define(overrides));
  return (overrides?: object) =>
    overrides !== undefined ? make(overrides) : (cached ??= make({}));
}
