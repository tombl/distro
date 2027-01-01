// SPDX-License-Identifier: MIT

import { lstat } from "node:fs/promises";
import { constants } from "node:os";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import {
  build as build_artifact,
  CommandFailure,
  httpStore,
  overlayStore,
  s3Store,
  type Store,
} from "../build/index.ts";
import { diskScratch, diskStore } from "../node/index.ts";
import { prune } from "../node/prune.ts";
import { published_cache } from "./cache.ts";
import { extract, replaceable } from "./extract.ts";
import { load_artifact } from "./load.ts";
import { progress } from "./progress.ts";
import { UsageError } from "./usage.ts";

export const build_usage = `Usage: lowland build [options] <module> [export]

Build the artifact a JavaScript or TypeScript module exports, or the one its
exported recipe returns when called without arguments. The module is imported
from the current directory, such as ./system.ts for a file or lowland/pkgs for
a package. The export defaults to the default export.

Importing a module runs its code on this machine.

Options:
  -o, --output <path>  Write the result to a path, or a file to stdout with -. Only a file is replaced
  -j, --jobs <n>       Run at most this many build machines at once (default: 1)
      --store <dir>    Keep results here instead of ~/.cache/lowland/build, and never delete them
      --cache <url>    Look in this store before https://cache.low.land: https:// or s3:// (repeatable)
      --no-cache       Don't look in https://cache.low.land
      --push <url>     Copy results to this s3:// store as they finish (repeatable)
      --no-scratch     Start compiler caches empty instead of keeping them between builds
      --offline        Use only the local store and download no sources
      --plain          Use text prefixes without live status (default in pipes)
  -q, --quiet          Show only errors
  -v, --verbose        Also show each step's command and cache key
      --json           Write the result to stdout as JSON
  -h, --help           Show help

An s3:// store needs AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_ENDPOINT_URL.
`;

/** The parsed form of `lowland build` arguments. */
export interface BuildArguments {
  module: string;
  export?: string;
  output?: string;
  jobs?: number;
  store?: string;
  caches: URL[];
  published_cache: boolean;
  push: URL[];
  scratch: boolean;
  offline: boolean;
  plain: boolean;
  quiet: boolean;
  verbose: boolean;
  json: boolean;
}

function parse_store(option: string, value: string): URL {
  const url = URL.parse(value);
  if (!url || !/^(https?|s3):$/.test(url.protocol) || !url.hostname)
    throw new UsageError(`${option} expects an https:// or s3:// URL, got ${value}`);
  if (option === "--push" && url.protocol !== "s3:")
    throw new UsageError(`--push expects an s3:// URL, because ${value} can only be read`);
  return url;
}

const open_store = (url: URL): Store => (url.protocol === "s3:" ? s3Store(url) : httpStore(url));

/** Parses `lowland build` arguments, or returns `undefined` for `--help`. */
export function parse_build_args(args: readonly string[]): BuildArguments | undefined {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {
        output: { type: "string", short: "o" },
        jobs: { type: "string", short: "j" },
        store: { type: "string" },
        cache: { type: "string", multiple: true, default: [] },
        "no-cache": { type: "boolean", default: false },
        push: { type: "string", multiple: true, default: [] },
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
  if (values.offline && values.push.length) throw new UsageError("--offline and --push conflict");
  if (values.quiet && values.verbose) throw new UsageError("--quiet and --verbose conflict");
  if (values.output === "-" && values.json) {
    throw new UsageError("--output - and --json both write to stdout");
  }
  return {
    module,
    export: name,
    output: values.output,
    jobs: values.jobs === undefined ? undefined : Number(values.jobs),
    store: values.store,
    caches: values.cache.map((value) => parse_store("--cache", value)),
    published_cache: !values["no-cache"],
    push: values.push.map((value) => parse_store("--push", value)),
    scratch: !values["no-scratch"],
    offline: values.offline,
    plain: values.plain,
    quiet: values.quiet,
    verbose: values.verbose,
    json: values.json,
  };
}

/** Turns the first signal into an abort, so a build stops its machines and closes its store. */
function interruptible() {
  const controller = new AbortController();
  const interrupt = (name: NodeJS.Signals) => {
    release();
    controller.abort(new Interrupted(name));
  };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  const release = () => {
    for (const name of signals) process.off(name, interrupt);
  };
  for (const name of signals) process.on(name, interrupt);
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
  const { output } = options;
  const path = output === "-" ? undefined : output;
  // Say so before a long build.
  if (path !== undefined && !replaceable(await lstat(path).catch(() => undefined))) {
    throw new Error(`${path} already exists`);
  }
  const push = options.push.map(open_store);
  const target = await load_artifact(options.module, options.export);

  const { signal, release } = interruptible();
  try {
    const store = diskStore(options.store);
    const monitor = progress(options, target);
    const remotes = options.offline ? [] : options.caches.map(open_store);
    if (options.published_cache && !options.offline) remotes.push(published_cache(monitor.warn));
    let result;
    try {
      result = await build_artifact(target, {
        store: overlayStore(store, ...remotes),
        push,
        scratch: options.scratch ? diskScratch() : undefined,
        jobs: options.jobs,
        offline: options.offline,
        whole: output !== undefined,
        signal,
        onProgress: monitor.on_progress,
        onStep: monitor.on_step,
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
      if (result.kind !== "file") throw new Error(`--output - needs a file, not a ${result.kind}`);
      const bytes = await result.read();
      await pipeline(bytes.stream(), process.stdout, { end: false, signal });
    }
    if (options.json) {
      const { kind, hash, target } = result;
      const line = `${JSON.stringify({ kind, hash, target })}\n`;
      await pipeline([line], process.stdout, { end: false, signal });
    }
    // Only the store that everything shares. A named one is its owner's to clean.
    if (options.store === undefined) await prune(store);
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
  const options = parse_build_args(args);
  if (!options) {
    process.stdout.write(build_usage);
    return 0;
  }
  try {
    await execute(options);
    return 0;
  } catch (error) {
    if (error instanceof Interrupted) return error.code;
    throw error;
  }
}
