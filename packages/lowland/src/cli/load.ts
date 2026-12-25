// SPDX-License-Identifier: MIT

import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { Artifact } from "../build/index.ts";

/**
 * Imports `specifier` as a module in `directory` would. Node does all the
 * resolution and loading, so package exports, import conditions and type
 * stripping work as they do in the project's own code.
 */
async function import_from(directory: string, specifier: string): Promise<object> {
  const parent = pathToFileURL(`${directory}/`).href;
  const hooks = registerHooks({
    resolve: (name, context, next) =>
      next(
        name,
        context.parentURL === import.meta.url ? { ...context, parentURL: parent } : context,
      ),
  });
  // Resolve synchronously and release the hook before running user code.
  // Import the URL so tsc cannot rewrite a user's relative .ts to .js.
  let url: string;
  try {
    url = import.meta.resolve(specifier);
  } finally {
    hooks.deregister();
  }
  return import(url);
}

/** Where the project's code failed, without the frames of Node and the CLI. */
function trace(error: unknown): string {
  if (!(error instanceof Error) || !error.stack) return String(error);
  return error.stack
    .split("\n")
    .filter(
      (line) =>
        !/^\s+at /.test(line) ||
        !(/\bnode:/.test(line) || line.includes(new URL(".", import.meta.url).href)),
    )
    .join("\n");
}

/** Loads the artifact a module exports, calling it first if it is a recipe. */
export async function load_artifact(
  specifier: string,
  name = "default",
  directory = process.cwd(),
): Promise<Artifact> {
  const what = name === "default" ? "the default export" : `export ${name}`;
  const module = await import_from(directory, specifier).catch((cause) => {
    throw new Error(`cannot import ${specifier}\n${trace(cause)}`, { cause });
  });
  if (!Object.hasOwn(module, name)) {
    const names = Object.keys(module);
    throw new Error(
      `${specifier} has no ${name === "default" ? "default export" : what}; ` +
        (names.length ? `it exports ${names.join(", ")}` : "it exports nothing"),
    );
  }
  let value = (module as Record<string, unknown>)[name];
  if (typeof value === "function") {
    try {
      value = value();
    } catch (cause) {
      throw new Error(`${what} of ${specifier} failed\n${trace(cause)}`, { cause });
    }
  }
  if (value instanceof Artifact) return value;
  // Artifacts are checked by class, so a second installation's don't count.
  if (typeof (value as Partial<Artifact> | undefined | null)?.source?.kind === "string") {
    throw new Error(
      `${what} of ${specifier} comes from another copy of lowland; run the one the project imports`,
    );
  }
  throw new Error(`${what} of ${specifier} is not an artifact or a recipe for one`);
}
