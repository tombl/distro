// SPDX-License-Identifier: MIT

import { type Artifact, exec, merge, tree, union } from "../../build/index.ts";
import { BUILD_ENV } from "./seed.ts";
import { settings, stdenv } from "./stdenv.ts";

interface Details {
  readonly name: string;
  /** The version upstream gave it. */
  readonly version: string;
  /** What it is for: a short phrase, without its name or a full stop. */
  readonly description: string;
  /** An SPDX license expression. */
  readonly license: string;
  /** Recipes of the packages it needs to run, or that a program linked with it needs. */
  readonly dependencies?: readonly Recipe[];
  /** Names of packages whose files this one's replace, such as BusyBox's for GNU sed. */
  readonly replaces?: readonly string[];
  /** Other names that packages can depend on it by, such as `python=3.13.14-r0`. */
  readonly provides?: readonly string[];
}

export interface CompileOptions extends Pick<Details, "name" | "version"> {
  /** The directory the build starts in, such as `source(pin)`. */
  readonly source: Artifact;
  /** Recipes of the packages the build uses. It gets their dependencies too. */
  readonly buildDependencies?: readonly Recipe[];
  /** Variables for the build, besides {@link BUILD_ENV}. */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * A script for `sh -e` that installs the package into `/out`, as in
   * `./configure --prefix=/` and `make DESTDIR=/out install`.
   */
  readonly build: string;
  /** The most memory a program it links can use, in bytes. Clang's default is 256 MiB. */
  readonly maxMemory?: number;
  /** What the build has besides its dependencies. Defaults to {@link stdenv}. */
  readonly root?: Artifact;
}

interface BuiltDetails extends Details, CompileOptions {
  readonly files?: never;
}

interface FinishedDetails extends Details {
  /**
   * The package's files, if it has no build, or its build makes more than the
   * package.
   */
  readonly files: Artifact;
}

export type PackageOptions = BuiltDetails | FinishedDetails;

export interface Package extends Required<Details> {
  /** What its build installed, without its dependencies. */
  readonly files: Artifact;
}

/** Makes a package. Each call returns the same one. */
export type Recipe = () => Package;

/**
 * Defines a package. The options are a function so that recipes can use each
 * other in any order: GNU make needs a shell to run, and the shell is built
 * with GNU make.
 *
 * ```ts
 * export const readline = pkg(() => ({
 *   name: "readline",
 *   version: pin.version,
 *   description: "Library for editing lines typed at a prompt",
 *   license: "GPL-3.0-or-later",
 *   source: source(pin),
 *   buildDependencies: [ncurses],
 *   build: `
 *     ./configure --prefix=/ --disable-shared --with-curses
 *     make -j$(nproc)
 *     make DESTDIR=/out install
 *   `,
 * }));
 * ```
 */
export function pkg(define: () => PackageOptions): Recipe {
  let made: Package | undefined;
  return () => (made ??= make_package(define()));
}

/** What a build leaves in `/out`. A package has one of its own, unless it gives `files`. */
export function compile(options: CompileOptions): Artifact {
  const { name, version, source, buildDependencies = [], env, build, maxMemory } = options;
  const { root = stdenv() } = options;
  return exec({
    label: `${name}-${version}`,
    root: merge(root, settings(maxMemory), install(buildDependencies), tree({ "/build": source })),
    cwd: "/build",
    env: { ...BUILD_ENV, ...env },
    // Output and errors are separate streams, which lose their order.
    argv: ["sh", "-ec", `exec 2>&1\nmkdir /out\n${build}`],
  });
}

function make_package(options: PackageOptions): Package {
  const { name, version, description, license } = options;
  const { dependencies = [], replaces = [], provides = [] } = options;
  const files = options.files ?? compile(options);
  return { name, version, description, license, dependencies, replaces, provides, files };
}

/** These packages and everything they need to run. */
export function closure(recipes: readonly Recipe[]): readonly Package[] {
  const found = new Set<Package>();
  const add = (recipe: Recipe) => {
    const made = recipe();
    if (found.has(made)) return;
    found.add(made);
    made.dependencies.forEach(add);
  };
  recipes.forEach(add);
  return [...found];
}

/**
 * The files of these packages and everything they need to run, as apk would
 * install them. It is an error if two packages differ on a file, unless one
 * replaces the other's.
 */
export function install(recipes: readonly Recipe[]): Artifact {
  const packages = closure(recipes);
  const layer_of = ({ replaces }: Package): number =>
    Math.max(
      0,
      ...packages.filter(({ name }) => replaces.includes(name)).map((other) => layer_of(other) + 1),
    );
  const layers: Artifact[][] = [];
  for (const made of packages) (layers[layer_of(made)] ??= []).push(made.files);
  return merge(...layers.map((files) => union(...files)));
}
