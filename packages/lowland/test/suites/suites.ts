// SPDX-License-Identifier: MIT

// Each program's source tree, built in a guest with the tests' own helpers.

import { readFileSync } from "node:fs";
import { type Artifact, exec, fetch, host, merge, tree } from "../../src/build/index.ts";
import { src as bash } from "../../src/pkgs/bash/recipe.ts";
import { src as busybox } from "../../src/pkgs/busybox/recipe.ts";
import { src as coreutils } from "../../src/pkgs/coreutils/recipe.ts";
import { src as diffutils } from "../../src/pkgs/diffutils/recipe.ts";
import { src as findutils } from "../../src/pkgs/findutils/recipe.ts";
import { src as gawk } from "../../src/pkgs/gawk/recipe.ts";
import { src as git } from "../../src/pkgs/git/recipe.ts";
import { src as grep } from "../../src/pkgs/grep/recipe.ts";
import { src as tar } from "../../src/pkgs/tar/recipe.ts";
import * as pkgs from "../../src/pkgs/index.ts";
import { config_site, CONFIG_SITE, with_max_memory } from "../../src/pkgs/lib/stdenv.ts";
import { build_command, type Program } from "./programs.ts";

const { lib } = pkgs;

const recipe = (program: Program, path: string) =>
  new URL(`../../src/pkgs/${program}/${path}`, import.meta.url);

interface Pin extends pkgs.lib.Pin {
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

function source(program: Program): Artifact {
  if (program === "tar")
    return lib.patch(tar(), [host(new URL("genfile-posix-spawn.patch", import.meta.url))]);
  if (program === "make" || program === "sed" || program === "jq")
    return lib.source(release(program).pin);
  return { bash, busybox, coreutils, diffutils, findutils, gawk, git, grep }[program]();
}

/** The source tree after its build, to go at /out. */
export function built(program: Program): Artifact {
  const { buildDeps, env, caches } = lib.ccache()(program);
  const deps = {
    bash: [pkgs.readline()],
    git: [pkgs.zlib()],
  } as Partial<Record<Program, pkgs.lib.Package[]>>;
  const root = lib.stdenv();
  return exec({
    label: `${program}'s suite`,
    root: merge(
      program === "git" || program === "jq" ? with_max_memory(root, 1024 ** 3) : root,
      lib.install(...buildDeps, pkgs.perl(), ...(deps[program] ?? [])),
      tree({
        [CONFIG_SITE]: config_site,
        "/out": source(program),
      }),
    ),
    cwd: "/out",
    env: { ...lib.BUILD_ENV, CONFIG_SITE, ...env },
    argv: build_command(program, true),
    caches,
  });
}

/** What the tests run in: every tool a guest can install that they use. The native system uses Alpine. */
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
      // jq tests its colours with "script -e", which BusyBox doesn't have.
      ...(program === "jq" ? [pkgs.utilLinux()] : []),
    ),
    tree({
      "/etc": host(new URL("etc/", import.meta.url)),
      "/dev": directory,
      "/proc": directory,
      "/sys": directory,
      "/tmp": directory,
      "/out": built(program),
    }),
  );
}
