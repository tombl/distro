// SPDX-License-Identifier: MIT

import { type Artifact, host } from "../../build/value.ts";

/** A module of a Go program: its path, version and the hash of its archive. */
export interface GoModule {
  readonly path: string;
  readonly version: string;
  /** The Subresource Integrity string of the archive proxy.golang.org has. */
  readonly integrity: string;
}

interface Port {
  readonly patch: string;
  /**
   * The one release the patch is for. It stands in for any older one that a
   * program asks for. Without it, the patch applies to every release.
   *
   * `go` is the language version in the release's go.mod. Go would compile it at
   * that of the older module instead, which may not have what it uses.
   */
  readonly release?: Omit<GoModule, "path"> & { readonly go: string };
}

// The modules that need changes for linux/wasm32. Most have files for each
// processor, and none for this one. A module that only uses these, or the
// standard library, needs no port of its own.
const PORTS: Readonly<Record<string, Port>> = {
  // System calls and their types, without the calls that require an MMU.
  // x/sys has no module dependencies, so we can use a newer release.
  // x-sys/generate.sh writes it.
  "golang.org/x/sys": {
    patch: "x-sys",
    release: {
      version: "v0.51.0",
      integrity: "sha256-EPnLYoEU4RzIY0VfrckwE+G2ZtyZJnw365El2rq0sCw=",
      go: "1.26",
    },
  },
};

const numbers = (version: string) =>
  (/^v(\d+)\.(\d+)\.(\d+)/.exec(version) ?? []).slice(1).map(Number);

function newer(a: string, b: string): boolean {
  const [x, y] = [numbers(a), numbers(b)];
  const i = x.findIndex((n, i) => n !== y[i]);
  return i >= 0 && x[i]! > y[i]!;
}

/**
 * What to build in place of a module, if it needs a port: the module, its patch,
 * and the language version to compile it at if that isn't the replaced one's.
 */
export function go_port(
  module: GoModule,
): { from: GoModule; patch: Artifact; go?: string } | undefined {
  if (!Object.hasOwn(PORTS, module.path)) return undefined;
  const { patch, release } = PORTS[module.path]!;
  if (release && newer(module.version, release.version))
    throw new Error(
      `the port of ${module.path} is for ${release.version}, and this program needs ${module.version}`,
    );
  const port = { patch: host(new URL(`./patches/${patch}.patch`, import.meta.url)) };
  if (!release) return { ...port, from: module };
  const { version, integrity, go } = release;
  return { ...port, from: { path: module.path, version, integrity }, go };
}
