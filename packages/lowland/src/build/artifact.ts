// SPDX-License-Identifier: MIT

import type { Hash } from "./store.ts";

/**
 * Something to build: a file, a directory or a symbolic link. Make one with
 * the functions in this module, and pass it to `build()`. Making one reads,
 * downloads and runs nothing.
 */
export type Artifact =
  | { readonly kind: "file"; readonly data: Blob | URL; readonly mode: number }
  | { readonly kind: "download"; readonly url: URL; readonly hash: Hash }
  | { readonly kind: "symlink"; readonly target: string }
  | {
      readonly kind: "tree";
      readonly entries: readonly (readonly [path: readonly string[], artifact: Artifact])[];
    }
  | { readonly kind: "union"; readonly parts: readonly Artifact[] }
  | { readonly kind: "merge"; readonly parts: readonly Artifact[] }
  | { readonly kind: "select"; readonly from: Artifact; readonly path: readonly string[] }
  | { readonly kind: "image"; readonly file: Artifact }
  | ({ readonly kind: "exec" } & Required<Omit<ExecOptions, "label">> & {
        readonly label: string;
      });

export interface ExecOptions {
  /** The directory that is the command's root filesystem. */
  readonly root: Artifact;
  /** The command and its arguments. */
  readonly argv: readonly string[];
  /** The whole environment. */
  readonly env?: Readonly<Record<string, string>>;
  /** The working directory. Defaults to `/`. */
  readonly cwd?: string;
  /** A name for progress and errors. Changing it rebuilds nothing. Defaults to the command. */
  readonly label?: string;
}

/** Splits an absolute path into names. */
function parse_path(path: string): readonly string[] {
  const names = path.split("/").filter(Boolean);
  if (!path.startsWith("/") || path.includes("\0") || names.some((name) => /^\.\.?$/.test(name)))
    throw new TypeError(`expected an absolute path without . or .., not ${JSON.stringify(path)}`);
  return names;
}

/**
 * A file with these contents. A URL is read at each build: it is for files
 * beside a recipe, such as `new URL("./fix.patch", import.meta.url)`. Use
 * {@link download} for anything from elsewhere.
 */
export function file(
  data: string | Uint8Array<ArrayBuffer> | Blob | URL,
  { mode = 0o644 }: { readonly mode?: number } = {},
): Artifact {
  const contents = data instanceof Blob || data instanceof URL ? data : new Blob([data]);
  return { kind: "file", data: contents, mode };
}

/**
 * A file downloaded from a URL. `integrity` is its SHA-256 as `nix hash file`
 * prints it, such as `sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=`.
 * The URL isn't used if the store has a file with that hash.
 */
export function download(url: string | URL, integrity: string): Artifact {
  const digest = /^sha256-([A-Za-z0-9+/]{43}=)$/.exec(integrity)?.[1];
  if (!digest) throw new TypeError(`expected integrity such as "sha256-…", not ${integrity}`);
  const bytes = Array.from(atob(digest), (byte) => byte.charCodeAt(0));
  const hash = bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return { kind: "download", url: new URL(url), hash };
}

/** A symbolic link. */
export function symlink(target: string): Artifact {
  if (!target || target.includes("\0"))
    throw new TypeError(`invalid symlink target ${JSON.stringify(target)}`);
  return { kind: "symlink", target };
}

/**
 * A directory with artifacts at these absolute paths. The directories above
 * them are made as needed. Paths can overlap where {@link union} would allow
 * it: `tree({ "/": source, "/config/site": file("…") })` adds a file to a
 * directory.
 */
export function tree(entries: Readonly<Record<string, Artifact>>): Artifact {
  return {
    kind: "tree",
    entries: Object.entries(entries).map(([path, artifact]) => [parse_path(path), artifact]),
  };
}

/**
 * Directories combined, in any order. It is an error if two of them have
 * something different at the same path, unless both have a directory there
 * with the same mode.
 */
export function union(...parts: Artifact[]): Artifact {
  return { kind: "union", parts };
}

/** Directories combined. Where two of them differ, the later one wins. */
export function merge(...parts: Artifact[]): Artifact {
  return { kind: "merge", parts };
}

/** What a directory has at an absolute path. Symbolic links aren't followed. */
export function select(from: Artifact, path: string): Artifact {
  return { kind: "select", from, path: parse_path(path) };
}

/** The directory in an uncompressed EROFS image. */
export function image(file: Artifact): Artifact {
  return { kind: "image", file };
}

/** What a command leaves at `/out`: a file, a directory or a symbolic link. */
export function exec(options: ExecOptions): Artifact {
  const { root, argv, env = {}, cwd = "/", label = argv.join(" ") } = options;
  if (!argv.length) throw new TypeError("exec() needs a command");
  return { kind: "exec", root, argv, env, cwd, label };
}
