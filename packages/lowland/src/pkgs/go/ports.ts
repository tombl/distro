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
  /** The first release that needs the port. */
  readonly since?: string;
}

// The modules that need changes for linux/wasm32. Most have files for each
// processor, and none for this one. A module that only uses these, or the
// standard library, needs no port of its own.
const PORTS: Readonly<Record<string, Port>> = {
  // System calls and their types, without mmap(). It keeps the rest of its API
  // and depends on no other module, so programs can use a newer release.
  // x-sys/generate.sh writes it.
  "golang.org/x/sys": {
    patch: "x-sys",
    release: {
      version: "v0.51.0",
      integrity: "sha256-EPnLYoEU4RzIY0VfrckwE+G2ZtyZJnw365El2rq0sCw=",
      go: "1.26",
    },
  },
  // These copy the files for another processor, mostly a 32-bit one.
  "golang.org/x/net": { patch: "x-net" },
  "github.com/creack/pty": { patch: "creack-pty" },
  "github.com/tklauser/go-sysconf": { patch: "go-sysconf" },
  // Before v3.24.3 its login records for arm64 have 32-bit times.
  "github.com/shirou/gopsutil/v3": {
    patch: "gopsutil",
    release: {
      version: "v3.24.5",
      integrity: "sha256-la5vWb8j00ANlr3TuMhBF+/71Zz6tqs3vWZ9Sw7XlRg=",
      go: "1.18",
    },
  },
  "github.com/shirou/gopsutil/v4": { patch: "gopsutil" },
  // It maps its database into memory. Here it reads it, so a program needs memory
  // for all of it. Older releases have the files it copies elsewhere.
  "go.etcd.io/bbolt": {
    patch: "bbolt",
    release: {
      version: "v1.5.1",
      integrity: "sha256-VsDxYFGhSdb41aTU0U/AowOhg/YZhrq861psXL/WehA=",
      go: "1.26",
    },
  },
  // These have functions that need mmap(). The first can do without it.
  "github.com/Azure/azure-sdk-for-go/sdk/storage/azblob": { patch: "azblob" },
  "github.com/tdewolff/parse/v2": { patch: "tdewolff-parse", since: "v2.7.17" },
  "github.com/tinylib/msgp": { patch: "msgp" },
  // It would map memory for its compiler, which has no wasm32. Its interpreter runs
  // everything here.
  "github.com/tetratelabs/wazero": { patch: "wazero" },
  // It builds func values from what reflect.Value.Pointer returns. Here that is
  // the address of the code, and a func value holds an index of a table.
  "github.com/goccy/go-json": {
    patch: "go-json",
    since: "v0.11.0",
    release: {
      version: "v0.12.0",
      integrity: "sha256-fNnNhBc9kYjAdRmSk8BR/PDX8UrkaNpREUCuoX8rR10=",
      go: "1.23",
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
  const { patch, release, since } = PORTS[module.path]!;
  if (since && newer(since, module.version)) return undefined;
  if (release && newer(module.version, release.version))
    throw new Error(
      `the port of ${module.path} is for ${release.version}, and this program needs ${module.version}`,
    );
  const port = { patch: host(new URL(`./patches/${patch}.patch`, import.meta.url)) };
  if (!release) return { ...port, from: module };
  const { version, integrity, go } = release;
  return { ...port, from: { path: module.path, version, integrity }, go };
}
