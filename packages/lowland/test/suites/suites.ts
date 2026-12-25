// SPDX-License-Identifier: MIT

// Each program's source tree, built in a guest with the tests' own helpers.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { type Artifact, exec, fetch, host, merge, tree } from "../../src/build/index.ts";
import { config as busybox_config } from "../../src/pkgs/busybox/recipe.ts";
import * as pkgs from "../../src/pkgs/index.ts";
import { config_site, CONFIG_SITE, with_max_memory } from "../../src/pkgs/lib/stdenv.ts";

const { lib } = pkgs;

export const PROGRAMS = [
  "bash",
  "busybox",
  "coreutils",
  "diffutils",
  "findutils",
  "gawk",
  "git",
  "grep",
  "jq",
  "make",
  "sed",
  "tar",
] as const;
export type Program = (typeof PROGRAMS)[number];

const recipe = (program: Program, path: string) =>
  new URL(`../../src/pkgs/${program}/${path}`, import.meta.url);

interface Pin extends lib.Pin {
  readonly patches?: readonly { url: string; integrity: string }[];
}

/** The archive a recipe pins, and the fixes its project published for it. */
export function release(program: Program): {
  archive: Artifact;
  fixes: readonly Artifact[];
  pin: Pin;
} {
  const pin = JSON.parse(readFileSync(recipe(program, "source.json"), "utf8")) as Pin;
  return {
    archive: fetch(pin.url, pin.integrity),
    fixes: (pin.patches ?? []).map(({ url, integrity }) => fetch(url, integrity)),
    pin,
  };
}

/** Files that a build needs beside the source. */
export function extras(program: Program): Readonly<Record<string, Artifact>> {
  if (program === "busybox") return { "/lowland.config": busybox_config };
  return {};
}

/** The files in a recipe's patches directory, in the order that it names them. */
function patches_of(program: Program): string[] {
  if (!existsSync(recipe(program, "patches"))) return [];
  const text = readFileSync(recipe(program, "recipe.ts"), "utf8");
  const place = (file: string) => {
    // Some recipes list only the names.
    const at = text.search(new RegExp(`["/]${file.replace(/\.patch$/, "")}(\\.patch)?"`));
    if (at < 0) throw new Error(`${program}'s recipe doesn't use ${file}`);
    return at;
  };
  return readdirSync(recipe(program, "patches")).sort((a, b) => place(a) - place(b));
}

/** The source that the recipe compiles. */
function source(program: Program): Artifact {
  const patches = patches_of(program);
  const { fixes, pin } = release(program);
  const bash = program === "bash" ? ["bash-clone.c", "bash-clone.h", "fork-shim.c"] : [];
  return tree({
    "/": lib.patch(
      lib.patch(lib.source(pin), fixes, { strip: 0 }),
      [
        ...patches.map((name) => host(recipe(program, `patches/${name}`))),
        // Its tests' genfile runs tar with fork().
        ...(program === "tar" ? [host(new URL("genfile-posix-spawn.patch", import.meta.url))] : []),
      ],
    ),
    ...extras(program),
    ...Object.fromEntries(bash.map((name) => [`/${name}`, host(recipe(program, name))])),
  });
}

/** The source tree after build.sh, to go at /out. */
export function built(program: Program): Artifact {
  const { buildDeps, env, caches } = lib.ccache()(program);
  const deps = {
    bash: [pkgs.readline()],
    git: [pkgs.zlib()],
  } as Partial<Record<Program, pkgs.lib.Package[]>>;
  const settings: Partial<Record<Program, Record<string, string>>> = {
    // Links to git for each of its commands, which would count as copies here.
    git: { SKIP_DASHED_BUILT_INS: "1" },
  };
  const root = lib.stdenv();
  return exec({
    label: `${program}'s suite`,
    root: merge(
      program === "git" || program === "jq" ? with_max_memory(root, 1024 ** 3) : root,
      lib.install(...buildDeps, pkgs.perl(), ...(deps[program] ?? [])),
      tree({
        [CONFIG_SITE]: config_site,
        "/build.sh": host(new URL("build.sh", import.meta.url)),
        "/out": source(program),
      }),
    ),
    cwd: "/out",
    env: { ...lib.BUILD_ENV, CONFIG_SITE, ...env, ...settings[program], LOWLAND: "1" },
    argv: ["sh", "/build.sh", program],
    caches,
  });
}

/** What the tests run in: every tool a guest can install that they use. native.nix has the same. */
export function system(program: Program): Artifact {
  const directory = tree({});
  return merge(
    lib.install(
      pkgs.bash(),
      pkgs.busybox(),
      pkgs.bzip2(),
      pkgs.coreutils(),
      pkgs.diffutils(),
      pkgs.findutils(),
      pkgs.gawk(),
      pkgs.grep(),
      pkgs.make(),
      pkgs.patch(),
      pkgs.perl(),
      pkgs.sed(),
      pkgs.xz(),
      pkgs.zstd(),
    ),
    tree({
      "/etc": host(new URL("etc/", import.meta.url)),
      "/dev": directory,
      "/proc": directory,
      "/sys": directory,
      "/tmp": directory,
      "/run.sh": host(new URL("run.sh", import.meta.url)),
      "/xargs.sh": host(new URL("xargs.sh", import.meta.url)),
      "/out": built(program),
    }),
  );
}
