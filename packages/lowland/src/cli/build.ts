// SPDX-License-Identifier: MIT

import { lstat } from "node:fs/promises";
import { constants } from "node:os";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import { build as buildArtifact, httpStore, overlayStore } from "../build/index.ts";
import { CommandFailure } from "../build/executor.ts";
import { diskScratch } from "../node/disk-scratch.ts";
import { buildCache, optionalStore, PUBLISHED_CACHE } from "./cache.ts";
import { extract } from "./extract.ts";
import { loadArtifact } from "./load.ts";
import { progress } from "./progress.ts";
import { ShellExit, shellOptions } from "./shell.ts";
import { UsageError } from "./usage.ts";

export const buildUsage = `Usage: lowland build [options] <module> [export]

Build the artifact a JavaScript or TypeScript module exports, or the one its
exported recipe returns when called without arguments. The module is imported
from the current directory, such as ./system.ts for a file or lowland/pkgs for
a package. The export defaults to the default export.

Importing a module runs its code on this machine.

Options:
  -o, --output <path>  Write the file, directory or symlink to a new path, or a file to stdout with -
  -j, --jobs <n>       Run at most this many build machines at once (default: 1)
      --shell <when>   Open a shell in the build machine: instead, on-error or after
      --store <dir>    Use a persistent store in place of the weekly CLI cache
      --cache <url>    Look in this HTTP store after the local one (repeatable)
      --no-cache       Don't look for finished builds in https://cache.low.land
      --no-scratch     Start compiler caches empty instead of keeping them between builds
      --offline        Use no HTTP stores and download no sources
      --plain          Use text prefixes without live status (default in pipes)
  -q, --quiet          Show only errors
  -v, --verbose        Also show each step's command and cache key
      --json           Write the result to stdout as JSON
  -h, --help           Show help
`;

const SHELL = ["instead", "on-error", "after"] as const;

/** The parsed form of `lowland build` arguments. */
export interface BuildArguments {
  module: string;
  export?: string;
  output?: string;
  jobs?: number;
  shell?: (typeof SHELL)[number];
  store?: string;
  caches: URL[];
  publishedCache: boolean;
  scratch: boolean;
  offline: boolean;
  plain: boolean;
  quiet: boolean;
  verbose: boolean;
  json: boolean;
}

function parse_cache(value: string): URL {
  const url = URL.parse(value);
  if (url?.protocol !== "https:" && url?.protocol !== "http:") {
    throw new UsageError(`--cache expects an HTTP URL, got ${value}`);
  }
  return url;
}

/** Parses `lowland build` arguments, or returns `undefined` for `--help`. */
export function parseBuildArgs(args: readonly string[]): BuildArguments | undefined {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {
        output: { type: "string", short: "o" },
        jobs: { type: "string", short: "j" },
        shell: { type: "string" },
        store: { type: "string" },
        cache: { type: "string", multiple: true, default: [] },
        "no-cache": { type: "boolean", default: false },
        "no-scratch": { type: "boolean", default: false },
        offline: { type: "boolean", default: false },
        plain: { type: "boolean", default: false },
        quiet: { type: "boolean", short: "q", default: false },
        verbose: { type: "boolean", short: "v", default: false },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  const { values, positionals } = parsed;
  if (values.help) return undefined;
  const [module, name, ...extra] = positionals;
  if (!module) throw new UsageError("missing <module>");
  if (name === "") throw new UsageError("[export] expects a name");
  if (extra.length) throw new UsageError(`unexpected argument ${extra[0]}`);
  if (values.output === "") throw new UsageError("--output expects a path");
  if (values.store === "") throw new UsageError("--store expects a path");
  if (
    values.jobs !== undefined &&
    (!/^[1-9][0-9]*$/.test(values.jobs) || !Number.isSafeInteger(Number(values.jobs)))
  ) {
    throw new UsageError(`--jobs expects a positive whole number, got ${values.jobs}`);
  }
  const shell = values.shell as BuildArguments["shell"];
  if (shell !== undefined && !SHELL.includes(shell)) {
    throw new UsageError(`--shell expects instead, on-error or after, got ${values.shell}`);
  }
  if (values.quiet && values.verbose) throw new UsageError("--quiet and --verbose conflict");
  const stdout = values.output === "-" ? "--output -" : values.json ? "--json" : undefined;
  if (values.output === "-" && values.json) {
    throw new UsageError("--output - and --json both write to stdout");
  }
  if (shell && stdout) throw new UsageError(`--shell and ${stdout} both write to stdout`);
  if (shell === "instead" && values.output !== undefined) {
    throw new UsageError("--shell instead has no result for --output to write");
  }
  return {
    module,
    export: name,
    output: values.output,
    jobs: values.jobs === undefined ? undefined : Number(values.jobs),
    shell,
    store: values.store,
    caches: values.cache.map(parse_cache),
    publishedCache: !values["no-cache"],
    scratch: !values["no-scratch"],
    offline: values.offline,
    plain: values.plain,
    quiet: values.quiet,
    verbose: values.verbose,
    json: values.json,
  };
}

/** Node says only "fetch failed", and why in the cause. */
function reason(error: unknown): string {
  const { cause, message } = error as Error;
  return cause instanceof Error ? cause.message : message;
}

/** Turns the first signal into an abort, so a build stops its machines and closes its store. */
function interruptible() {
  const controller = new AbortController();
  const interrupt = (name: NodeJS.Signals) => {
    release();
    controller.abort(new Interrupted(name));
  };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  const release = () => signals.forEach((name) => process.off(name, interrupt));
  signals.forEach((name) => process.on(name, interrupt));
  return { signal: controller.signal, release };
}

class Interrupted extends Error {
  readonly code: number;

  constructor(name: NodeJS.Signals) {
    super(`interrupted by ${name}`);
    this.code = 128 + constants.signals[name];
  }
}

async function execute(options: BuildArguments): Promise<void> {
  const { output, shell } = options;
  const path = output === "-" ? undefined : output;
  // Writing the result refuses to replace anything. Say so before a long build.
  if (path !== undefined && (await lstat(path).catch(() => undefined))) {
    throw new Error(`${path} already exists`);
  }
  const target = await loadArtifact(options.module, options.export);

  const { signal, release } = interruptible();
  try {
    const cache = await buildCache(options.store);
    try {
      const monitor = progress(options, target);
      const remotes = options.offline ? [] : options.caches.map((url) => httpStore(url));
      if (options.publishedCache && !options.offline)
        remotes.push(
          optionalStore(httpStore(PUBLISHED_CACHE), (error) =>
            monitor.warn(`continuing without ${PUBLISHED_CACHE.host}: ${reason(error)}`),
          ),
        );
      let result;
      try {
        result = await buildArtifact(target, {
          ...(shell && shellOptions(shell, target, monitor.suspend, !options.quiet)),
          store: remotes.length ? overlayStore(cache.store, ...remotes) : cache.store,
          scratch: options.scratch ? diskScratch() : undefined,
          jobs: options.jobs,
          offline: options.offline,
          signal,
          onProgress: monitor.onProgress,
          onStep: monitor.onStep,
        });
      } catch (error) {
        monitor.close(false);
        if (error instanceof CommandFailure && !options.quiet)
          throw new Error(error.summary, { cause: error });
        throw error;
      }
      monitor.close();

      if (path !== undefined) {
        await extract(result, path, signal);
      } else if (output === "-") {
        if (result.kind !== "file")
          throw new Error(`--output - needs a file, not a ${result.kind}`);
        const bytes = await result.read();
        await pipeline(bytes.stream(), process.stdout, { end: false, signal });
      }
      if (options.json) {
        const { kind, hash, target } = result;
        process.stdout.write(`${JSON.stringify({ kind, hash, target })}\n`);
      }
    } finally {
      await cache.close();
    }
  } catch (error) {
    // Whatever an interrupted operation failed with, the signal is why.
    signal.throwIfAborted();
    throw error;
  } finally {
    release();
  }
}

/** Runs `lowland build`, resolving to the status to exit with. */
export async function build(args: string[]): Promise<number> {
  const options = parseBuildArgs(args);
  if (!options) {
    process.stdout.write(buildUsage);
    return 0;
  }
  try {
    await execute(options);
    return 0;
  } catch (error) {
    if (error instanceof ShellExit || error instanceof Interrupted) return error.code;
    throw error;
  }
}
