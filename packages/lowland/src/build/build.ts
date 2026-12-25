// SPDX-License-Identifier: MIT

import { type ImageDirectory, type ImageNode, readImage } from "../erofs.ts";
import { platform } from "../platform.ts";
import type { Artifact } from "./artifact.ts";
import { limiter } from "./limiter.ts";
import { type Hash, sha256, type Store } from "./store.ts";
import { decodeEntry, describe, type Entry, encodeEntry, nest, Trees } from "./trees.ts";

/** A command to run. */
export interface Step {
  readonly label: string;
  /** Its root filesystem. */
  readonly root: ImageDirectory;
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
}

/** Runs commands. */
export interface Executor {
  /**
   * Names everything about how commands run that can change what they make.
   * A step runs again when this changes.
   */
  readonly identity: string;
  /** Runs a command and returns what it left at `/out`. */
  run(
    step: Step,
    options: { readonly signal: AbortSignal; log(output: Uint8Array): void },
  ): Promise<ImageNode>;
}

export type BuildEvent =
  | { readonly type: "start"; readonly label: string }
  | { readonly type: "log"; readonly label: string; readonly output: Uint8Array }
  | {
      readonly type: "done";
      readonly label: string;
      /** Whether the store had the result, so that nothing ran. */
      readonly cached: boolean;
    };

export interface BuildOptions {
  readonly store: Store;
  readonly executor: Executor;
  /** How many commands can run at a time. Defaults to 1. */
  readonly jobs?: number;
  readonly signal?: AbortSignal;
  readonly onProgress?: (event: BuildEvent) => void;
}

const DOWNLOADS = 8;
/** How long to wait before each new attempt at a download. */
const RETRY_DELAYS = [500, 3000];
const SERVER_IS_BUSY = new Set([408, 429, 500, 502, 503, 504]);

async function fetch_blob(url: URL, signal: AbortSignal): Promise<Blob> {
  for (let attempt = 0; ; attempt++) {
    let problem: string;
    let can_retry = true;
    try {
      const response = await fetch(url, { signal });
      if (response.ok) return await response.blob();
      await response.body?.cancel();
      problem = `${response.status} ${response.statusText}`;
      can_retry = SERVER_IS_BUSY.has(response.status);
    } catch (error) {
      signal.throwIfAborted();
      // Node's message is only "fetch failed".
      const { message, cause } = error as Error;
      problem = cause instanceof Error ? cause.message || message : message;
    }
    const delay = RETRY_DELAYS[attempt];
    if (!can_retry || delay === undefined)
      throw new Error(`could not download ${url.href}: ${problem}`);
    await new Promise((resolve) => setTimeout(resolve, delay));
    signal.throwIfAborted();
  }
}

/** What to call an artifact in an error. */
function name_of(artifact: Artifact): string {
  switch (artifact.kind) {
    case "exec":
      return artifact.label;
    case "download":
      return artifact.url.href;
    case "file":
      return artifact.data instanceof URL ? artifact.data.href : "a file";
    case "select":
      return `/${artifact.path.join("/")} of ${name_of(artifact.from)}`;
    case "image":
      return name_of(artifact.file);
    default:
      return `a ${artifact.kind}`;
  }
}

/**
 * Builds an artifact and everything it needs. A command runs only if the
 * store has no result for the same command in the same root filesystem, so
 * changing an input reruns only the steps whose files it changes.
 *
 * The result is the same kind of tree that `writeImage()` takes.
 */
export async function build(artifact: Artifact, options: BuildOptions): Promise<ImageNode> {
  const { store, executor, jobs = 1, onProgress } = options;
  const failure = new AbortController();
  const signal = AbortSignal.any([failure.signal, ...(options.signal ? [options.signal] : [])]);
  const trees = new Trees(store);
  const limit_steps = limiter(jobs);
  const limit_downloads = limiter(DOWNLOADS);
  const built = new Map<Artifact, Promise<Entry>>();
  const steps = new Map<Hash, Promise<Entry>>();

  const build_directory = async (artifact: Artifact, what = name_of(artifact)) => {
    const entry = await build_entry(artifact);
    if (entry.type !== "directory")
      throw new TypeError(`${what} is ${describe(entry)}, not a directory`);
    return entry;
  };

  /** Returns the result recorded for a key, if the store still has all of it. */
  const recall = async (key: Hash) => {
    const result = await store.getResult(key);
    const entry = result === undefined ? undefined : decodeEntry(result);
    return entry && (await trees.has(entry)) ? entry : undefined;
  };

  const download = async (url: URL, hash: Hash): Promise<Entry> => {
    let blob = await store.get(hash);
    // Nothing says what size it should be, and a crash can leave it cut short.
    if (blob && (await sha256(new Uint8Array(await blob.arrayBuffer()))) !== hash) blob = undefined;
    if (!blob) {
      blob = await limit_downloads(() => fetch_blob(url, signal));
      const actual = await store.put(blob);
      if (actual !== hash) throw new Error(`${url.href} has SHA-256 ${actual}, not ${hash}`);
    }
    return { type: "file", mode: 0o644, size: blob.size, hash };
  };

  const run_step = async (step: Artifact & { kind: "exec" }): Promise<Entry> => {
    const { label, argv, env, cwd } = step;
    const root = await build_directory(step.root, `the root of ${label}`);
    const sorted_env = Object.entries(env).sort(([a], [b]) => (a < b ? -1 : 1));
    const identity = JSON.stringify([executor.identity, argv, sorted_env, cwd, root.hash]);
    const key = await sha256(new TextEncoder().encode(identity));
    const run = async () => {
      const known = await recall(key);
      if (known) {
        onProgress?.({ type: "done", label, cached: true });
        return known;
      }
      return limit_steps(async () => {
        signal.throwIfAborted();
        onProgress?.({ type: "start", label });
        const output = await executor.run(
          { label, argv, env, cwd, root: await trees.load(root) },
          { signal, log: (output) => onProgress?.({ type: "log", label, output }) },
        );
        signal.throwIfAborted();
        const entry = await trees.save(output);
        await store.putResult(key, encodeEntry(entry));
        onProgress?.({ type: "done", label, cached: false });
        return entry;
      });
    };
    const running = steps.get(key) ?? run();
    steps.set(key, running);
    return running;
  };

  const make = async (artifact: Artifact): Promise<Entry> => {
    switch (artifact.kind) {
      case "symlink":
        return { type: "symlink", target: artifact.target };
      case "file": {
        const { data, mode } = artifact;
        const blob = data instanceof URL ? new Blob([await platform.read(data)]) : data;
        return trees.save({ type: "file", mode, data: blob });
      }
      case "download":
        return download(artifact.url, artifact.hash);
      case "tree": {
        const layers = await Promise.all(
          artifact.entries.map(async ([path, child]) => {
            const entry = nest(path, await build_entry(child));
            if (entry.type !== "directory")
              throw new TypeError(`${name_of(child)} is ${describe(entry)}, not a directory`);
            return { entry, from: name_of(child) };
          }),
        );
        return trees.combine(layers, { replace: false });
      }
      case "union":
      case "merge": {
        const layers = await Promise.all(
          artifact.parts.map(async (part) => ({
            entry: await build_directory(part),
            from: name_of(part),
          })),
        );
        return trees.combine(layers, { replace: artifact.kind === "merge" });
      }
      case "select": {
        let entry = await build_entry(artifact.from);
        for (const name of artifact.path) {
          const next = entry.type === "directory" && (await trees.read(entry)).get(name);
          if (!next) throw new Error(`there is no ${name_of(artifact)}`);
          entry = next;
        }
        return entry;
      }
      case "image": {
        const file = await build_entry(artifact.file);
        const key = await sha256(new TextEncoder().encode(`image ${encodeEntry(file)}`));
        const known = await recall(key);
        if (known) return known;
        const node = await trees.load(file);
        if (node.type !== "file")
          throw new TypeError(`${name_of(artifact)} is ${describe(file)}, not an image`);
        const entry = await trees.save(await readImage(node.data));
        await store.putResult(key, encodeEntry(entry));
        return entry;
      }
      case "exec":
        return run_step(artifact);
    }
  };

  /** Builds each artifact once, wherever it is used. */
  const build_entry = (artifact: Artifact): Promise<Entry> => {
    let entry = built.get(artifact);
    if (!entry) {
      entry = Promise.resolve()
        .then(() => {
          signal.throwIfAborted();
          return make(artifact);
        })
        // The root of a directory that is used by itself has no mode of its own.
        .then((entry) => (entry.type === "directory" ? { ...entry, mode: 0o755 } : entry))
        .catch((error) => {
          failure.abort(error);
          throw error;
        });
      built.set(artifact, entry);
    }
    return entry;
  };

  try {
    return await trees.load(await build_entry(artifact));
  } catch (error) {
    // Return only when nothing is running or writing to the store any more.
    failure.abort(error);
    for (let count = 0; count < built.size;) {
      count = built.size;
      await Promise.allSettled(built.values());
    }
    throw signal.reason;
  }
}
